import crypto from "node:crypto";

import { Client } from "pg";

import type { AppConfig } from "../types/app";
import type {
  DatabaseColumnSnapshot,
  DatabaseConstraintSnapshot,
  DatabaseFunctionSnapshot,
  DatabaseIndexSnapshot,
  DatabasePolicySnapshot,
  DatabaseRowCountSnapshot,
  DatabaseSequenceSnapshot,
  DatabaseSnapshot,
  DatabaseTableSnapshot,
  DatabaseTriggerSnapshot,
  DatabaseValidationCategory,
  DatabaseValidationCategoryDiff,
  DatabaseValidationReport,
  DatabaseViewSnapshot
} from "../types/backup-validation";
import { BackupOperationError } from "../utils/backup-errors";
import { sanitizeErrorMessage } from "../utils/security";
import { nowIso } from "../utils/time";
import type { DatabaseConnectionSettingsService } from "./database-connection-settings-service";
import type { LoggerService } from "./logger-service";

const VALIDATION_CATEGORIES: DatabaseValidationCategory[] = [
  "schemas",
  "tables",
  "columns",
  "views",
  "materializedViews",
  "indexes",
  "constraints",
  "functions",
  "triggers",
  "policies",
  "sequences",
  "rowCounts"
];

function normalizeDefinition(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().replace(/;$/, "");
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, "\"\"")}"`;
}

function createSnapshotHash(snapshot: DatabaseSnapshot): string {
  const payload = {
    managedSchemas: snapshot.managedSchemas,
    schemas: snapshot.schemas,
    tables: snapshot.tables,
    columns: snapshot.columns,
    views: snapshot.views,
    materializedViews: snapshot.materializedViews,
    indexes: snapshot.indexes,
    constraints: snapshot.constraints,
    functions: snapshot.functions,
    triggers: snapshot.triggers,
    policies: snapshot.policies,
    sequences: snapshot.sequences,
    rowCounts: snapshot.rowCounts
  };

  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function emptyDiff(): DatabaseValidationCategoryDiff {
  return {
    missing: [],
    unexpected: [],
    mismatched: []
  };
}

function diffCategory(source: Map<string, string>, target: Map<string, string>): DatabaseValidationCategoryDiff {
  const diff = emptyDiff();

  for (const [key, sourceValue] of source.entries()) {
    const targetValue = target.get(key);
    if (targetValue === undefined) {
      diff.missing.push(key);
      continue;
    }

    if (sourceValue !== targetValue) {
      diff.mismatched.push(key);
    }
  }

  for (const key of target.keys()) {
    if (!source.has(key)) {
      diff.unexpected.push(key);
    }
  }

  diff.missing.sort();
  diff.unexpected.sort();
  diff.mismatched.sort();
  return diff;
}

function buildSnapshotMaps(snapshot: DatabaseSnapshot): Record<DatabaseValidationCategory, Map<string, string>> {
  return {
    schemas: new Map(snapshot.schemas.map((schema) => [schema, schema])),
    tables: new Map(snapshot.tables.map((table) => [`${table.schema}.${table.table}`, `${table.schema}.${table.table}`])),
    columns: new Map(
      snapshot.columns.map((column) => [
        `${column.schema}.${column.table}.${column.column}`,
        [
          String(column.ordinalPosition),
          column.dataType,
          String(column.nullable),
          normalizeDefinition(column.defaultValue),
          column.identity ?? ""
        ].join("|")
      ])
    ),
    views: new Map(
      snapshot.views.map((view) => [`${view.schema}.${view.name}`, normalizeDefinition(view.definition)])
    ),
    materializedViews: new Map(
      snapshot.materializedViews.map((view) => [`${view.schema}.${view.name}`, normalizeDefinition(view.definition)])
    ),
    indexes: new Map(
      snapshot.indexes.map((index) => [
        `${index.schema}.${index.table}.${index.name}`,
        normalizeDefinition(index.definition)
      ])
    ),
    constraints: new Map(
      snapshot.constraints.map((constraint) => [
        `${constraint.schema}.${constraint.table}.${constraint.name}`,
        `${constraint.constraintType}|${normalizeDefinition(constraint.definition)}`
      ])
    ),
    functions: new Map(
      snapshot.functions.map((fn) => [
        `${fn.schema}.${fn.name}(${normalizeDefinition(fn.identityArguments)})`,
        normalizeDefinition(fn.definition)
      ])
    ),
    triggers: new Map(
      snapshot.triggers.map((trigger) => [
        `${trigger.schema}.${trigger.table}.${trigger.name}`,
        normalizeDefinition(trigger.definition)
      ])
    ),
    policies: new Map(
      snapshot.policies.map((policy) => [
        `${policy.schema}.${policy.table}.${policy.name}`,
        [
          policy.permissive,
          policy.command,
          [...policy.roles].sort().join(","),
          normalizeDefinition(policy.usingExpression),
          normalizeDefinition(policy.withCheckExpression)
        ].join("|")
      ])
    ),
    sequences: new Map(
      snapshot.sequences.map((sequence) => [
        `${sequence.schema}.${sequence.name}`,
        [
          sequence.startValue,
          sequence.minValue,
          sequence.maxValue,
          sequence.incrementBy,
          sequence.cacheSize,
          sequence.cycle,
          sequence.lastValue
        ].join("|")
      ])
    ),
    rowCounts: new Map(
      snapshot.rowCounts.map((rowCount) => [`${rowCount.schema}.${rowCount.table}`, rowCount.rowCount])
    )
  };
}

export function compareSnapshots(
  source: DatabaseSnapshot,
  target: DatabaseSnapshot
): DatabaseValidationReport {
  const sourceMaps = buildSnapshotMaps(source);
  const targetMaps = buildSnapshotMaps(target);

  const categories = Object.fromEntries(
    VALIDATION_CATEGORIES.map((category) => [category, diffCategory(sourceMaps[category], targetMaps[category])])
  ) as DatabaseValidationReport["categories"];

  const categoriesWithDifferences = Object.values(categories).filter(
    (category) =>
      category.missing.length > 0 || category.unexpected.length > 0 || category.mismatched.length > 0
  ).length;

  const totalDifferences = Object.values(categories).reduce(
    (sum, category) => sum + category.missing.length + category.unexpected.length + category.mismatched.length,
    0
  );

  const sourceObjects = Object.values(sourceMaps).reduce((sum, category) => sum + category.size, 0);
  const targetObjects = Object.values(targetMaps).reduce((sum, category) => sum + category.size, 0);

  return {
    matched: categoriesWithDifferences === 0,
    managedSchemas: [...source.managedSchemas],
    sourceHash: createSnapshotHash(source),
    targetHash: createSnapshotHash(target),
    summary: {
      sourceObjects,
      targetObjects,
      totalCategories: VALIDATION_CATEGORIES.length,
      categoriesWithDifferences,
      totalDifferences
    },
    categories
  };
}

function summarizeSnapshot(snapshot: DatabaseSnapshot) {
  return {
    schemas: snapshot.schemas.length,
    tables: snapshot.tables.length,
    columns: snapshot.columns.length,
    views: snapshot.views.length,
    materializedViews: snapshot.materializedViews.length,
    indexes: snapshot.indexes.length,
    constraints: snapshot.constraints.length,
    functions: snapshot.functions.length,
    triggers: snapshot.triggers.length,
    policies: snapshot.policies.length,
    sequences: snapshot.sequences.length,
    rowCounts: snapshot.rowCounts.length
  };
}

export interface DatabaseSnapshotProvider {
  snapshot(connectionString: string, managedSchemas: string[]): Promise<DatabaseSnapshot>;
  resetSchemas(connectionString: string, managedSchemas: string[]): Promise<void>;
}

export class PostgresSnapshotProvider implements DatabaseSnapshotProvider {
  public constructor(private readonly timeoutMs: number) {}

  public async snapshot(connectionString: string, managedSchemas: string[]): Promise<DatabaseSnapshot> {
    const client = this.createClient(connectionString);

    try {
      await client.connect();

      const schemas = await this.queryRows<{ schema_name: string }>(
        client,
        `
          SELECT nspname AS schema_name
          FROM pg_namespace
          WHERE nspname = ANY($1::text[])
          ORDER BY nspname;
        `,
        [managedSchemas]
      );

      const tables = await this.queryRows<{ schema_name: string; table_name: string }>(
        client,
        `
          SELECT table_schema AS schema_name, table_name
          FROM information_schema.tables
          WHERE table_schema = ANY($1::text[])
            AND table_type = 'BASE TABLE'
          ORDER BY table_schema, table_name;
        `,
        [managedSchemas]
      );

      const columns = await this.queryRows<{
        schema_name: string;
        table_name: string;
        column_name: string;
        ordinal_position: number;
        data_type: string;
        is_nullable: boolean;
        default_value: string | null;
        identity_generation: string | null;
      }>(
        client,
        `
          SELECT
            n.nspname AS schema_name,
            c.relname AS table_name,
            a.attname AS column_name,
            a.attnum AS ordinal_position,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            NOT a.attnotnull AS is_nullable,
            pg_get_expr(ad.adbin, ad.adrelid) AS default_value,
            NULLIF(a.attidentity, '') AS identity_generation
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
          WHERE n.nspname = ANY($1::text[])
            AND c.relkind IN ('r', 'p')
            AND a.attnum > 0
            AND NOT a.attisdropped
          ORDER BY n.nspname, c.relname, a.attnum;
        `,
        [managedSchemas]
      );

      const views = await this.queryRows<{ schema_name: string; name: string; definition: string }>(
        client,
        `
          SELECT schemaname AS schema_name, viewname AS name, definition
          FROM pg_views
          WHERE schemaname = ANY($1::text[])
          ORDER BY schemaname, viewname;
        `,
        [managedSchemas]
      );

      const materializedViews = await this.queryRows<{ schema_name: string; name: string; definition: string }>(
        client,
        `
          SELECT schemaname AS schema_name, matviewname AS name, definition
          FROM pg_matviews
          WHERE schemaname = ANY($1::text[])
          ORDER BY schemaname, matviewname;
        `,
        [managedSchemas]
      );

      const indexes = await this.queryRows<{
        schema_name: string;
        table_name: string;
        name: string;
        definition: string;
      }>(
        client,
        `
          SELECT schemaname AS schema_name, tablename AS table_name, indexname AS name, indexdef AS definition
          FROM pg_indexes
          WHERE schemaname = ANY($1::text[])
          ORDER BY schemaname, tablename, indexname;
        `,
        [managedSchemas]
      );

      const constraints = await this.queryRows<{
        schema_name: string;
        table_name: string;
        name: string;
        constraint_type: string;
        definition: string;
      }>(
        client,
        `
          SELECT
            n.nspname AS schema_name,
            c.relname AS table_name,
            con.conname AS name,
            CASE con.contype
              WHEN 'p' THEN 'primary'
              WHEN 'f' THEN 'foreign'
              WHEN 'u' THEN 'unique'
              WHEN 'c' THEN 'check'
              WHEN 'x' THEN 'exclusion'
              ELSE con.contype::text
            END AS constraint_type,
            pg_get_constraintdef(con.oid, true) AS definition
          FROM pg_constraint con
          JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ANY($1::text[])
          ORDER BY n.nspname, c.relname, con.conname;
        `,
        [managedSchemas]
      );

      const functions = await this.queryRows<{
        schema_name: string;
        name: string;
        identity_arguments: string;
        definition: string;
      }>(
        client,
        `
          SELECT
            n.nspname AS schema_name,
            p.proname AS name,
            pg_get_function_identity_arguments(p.oid) AS identity_arguments,
            pg_get_functiondef(p.oid) AS definition
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = ANY($1::text[])
          ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid);
        `,
        [managedSchemas]
      );

      const triggers = await this.queryRows<{
        schema_name: string;
        table_name: string;
        name: string;
        definition: string;
      }>(
        client,
        `
          SELECT
            n.nspname AS schema_name,
            c.relname AS table_name,
            t.tgname AS name,
            pg_get_triggerdef(t.oid, true) AS definition
          FROM pg_trigger t
          JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ANY($1::text[])
            AND NOT t.tgisinternal
          ORDER BY n.nspname, c.relname, t.tgname;
        `,
        [managedSchemas]
      );

      const policies = await this.queryRows<{
        schema_name: string;
        table_name: string;
        name: string;
        permissive: string;
        roles: string[];
        command: string;
        using_expression: string | null;
        with_check_expression: string | null;
      }>(
        client,
        `
          SELECT
            schemaname AS schema_name,
            tablename AS table_name,
            policyname AS name,
            permissive,
            roles,
            cmd AS command,
            qual AS using_expression,
            with_check AS with_check_expression
          FROM pg_policies
          WHERE schemaname = ANY($1::text[])
          ORDER BY schemaname, tablename, policyname;
        `,
        [managedSchemas]
      );

      const sequences = await this.queryRows<{
        schema_name: string;
        name: string;
        start_value: string;
        min_value: string;
        max_value: string;
        increment_by: string;
        cache_size: string;
        cycle: boolean;
        last_value: string | null;
      }>(
        client,
        `
          SELECT
            schemaname AS schema_name,
            sequencename AS name,
            start_value::text,
            min_value::text,
            max_value::text,
            increment_by::text,
            cache_size::text,
            cycle,
            last_value::text
          FROM pg_sequences
          WHERE schemaname = ANY($1::text[])
          ORDER BY schemaname, sequencename;
        `,
        [managedSchemas]
      );

      const rowCounts = await this.loadRowCounts(client, tables);

      return {
        capturedAt: nowIso(),
        managedSchemas: [...managedSchemas],
        schemas: schemas.map((row) => row.schema_name),
        tables: tables.map<DatabaseTableSnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name
        })),
        columns: columns.map<DatabaseColumnSnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name,
          column: row.column_name,
          ordinalPosition: row.ordinal_position,
          dataType: row.data_type,
          nullable: row.is_nullable,
          defaultValue: row.default_value,
          identity: row.identity_generation
        })),
        views: views.map<DatabaseViewSnapshot>((row) => ({
          schema: row.schema_name,
          name: row.name,
          definition: row.definition
        })),
        materializedViews: materializedViews.map<DatabaseViewSnapshot>((row) => ({
          schema: row.schema_name,
          name: row.name,
          definition: row.definition
        })),
        indexes: indexes.map<DatabaseIndexSnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name,
          name: row.name,
          definition: row.definition
        })),
        constraints: constraints.map<DatabaseConstraintSnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name,
          name: row.name,
          constraintType: row.constraint_type,
          definition: row.definition
        })),
        functions: functions.map<DatabaseFunctionSnapshot>((row) => ({
          schema: row.schema_name,
          name: row.name,
          identityArguments: row.identity_arguments,
          definition: row.definition
        })),
        triggers: triggers.map<DatabaseTriggerSnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name,
          name: row.name,
          definition: row.definition
        })),
        policies: policies.map<DatabasePolicySnapshot>((row) => ({
          schema: row.schema_name,
          table: row.table_name,
          name: row.name,
          permissive: row.permissive,
          roles: row.roles ?? [],
          command: row.command,
          usingExpression: row.using_expression,
          withCheckExpression: row.with_check_expression
        })),
        sequences: sequences.map<DatabaseSequenceSnapshot>((row) => ({
          schema: row.schema_name,
          name: row.name,
          startValue: row.start_value,
          minValue: row.min_value,
          maxValue: row.max_value,
          incrementBy: row.increment_by,
          cacheSize: row.cache_size,
          cycle: String(row.cycle),
          lastValue: row.last_value ?? "NULL"
        })),
        rowCounts
      };
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  public async resetSchemas(connectionString: string, managedSchemas: string[]): Promise<void> {
    const client = this.createClient(connectionString);

    try {
      await client.connect();
      await client.query("BEGIN;");

      for (const schema of managedSchemas) {
        await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE;`);
      }

      await client.query("COMMIT;");
    } catch (error) {
      await client.query("ROLLBACK;").catch(() => undefined);
      throw error;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private createClient(connectionString: string): Client {
    return new Client({
      connectionString,
      statement_timeout: this.timeoutMs,
      query_timeout: this.timeoutMs,
      application_name: "backup-recovery-supabase"
    });
  }

  private async queryRows<T>(
    client: Client,
    query: string,
    values: unknown[]
  ): Promise<T[]> {
    const result = await client.query(query, values);
    return result.rows as T[];
  }

  private async loadRowCounts(
    client: Client,
    tables: Array<{ schema_name: string; table_name: string }>
  ): Promise<DatabaseRowCountSnapshot[]> {
    const rowCounts: DatabaseRowCountSnapshot[] = [];

    for (const table of tables) {
      const result = await client.query<{ row_count: string }>(
        `SELECT COUNT(*)::text AS row_count FROM ${quoteIdentifier(table.schema_name)}.${quoteIdentifier(table.table_name)};`
      );

      rowCounts.push({
        schema: table.schema_name,
        table: table.table_name,
        rowCount: result.rows[0]?.row_count ?? "0"
      });
    }

    return rowCounts;
  }
}

export class DatabaseSnapshotService {
  public constructor(
    private readonly config: AppConfig,
    private readonly logger: LoggerService,
    private readonly connectionSettings: DatabaseConnectionSettingsService,
    private readonly provider: DatabaseSnapshotProvider = new PostgresSnapshotProvider(
      config.validationTimeoutSeconds * 1000
    )
  ) {}

  public getManagedSchemas(): string[] {
    return [...this.config.managedSchemas];
  }

  public async captureSourceSnapshot(): Promise<DatabaseSnapshot> {
    return this.captureSnapshot("source", this.connectionSettings.getSourceDatabaseUrl());
  }

  public async captureTargetSnapshot(): Promise<DatabaseSnapshot> {
    return this.captureSnapshot("target", this.connectionSettings.getTargetDatabaseUrl());
  }

  public async resetTargetSchemas(): Promise<void> {
    if (!this.config.resetManagedSchemasBeforeRestore) {
      return;
    }

    try {
      await this.provider.resetSchemas(this.connectionSettings.getTargetDatabaseUrl(), this.config.managedSchemas);
      this.logger.info({
        category: "schema_reset",
        message: "Managed schemas reset on target before restore",
        stage: "target_reset",
        details: {
          managedSchemas: this.config.managedSchemas
        },
        source: "database-snapshot"
      });
    } catch (error) {
      throw new BackupOperationError(
        "TARGET_VALIDATION_FAILED",
        "target_reset",
        `Failed to reset managed schemas on target: ${sanitizeErrorMessage(error)}`
      );
    }
  }

  public compare(source: DatabaseSnapshot, target: DatabaseSnapshot): DatabaseValidationReport {
    return compareSnapshots(source, target);
  }

  public formatValidationFailure(report: DatabaseValidationReport): string {
    const fragments = VALIDATION_CATEGORIES.flatMap((category) => {
      const diff = report.categories[category];
      const parts: string[] = [];

      if (diff.missing.length > 0) {
        parts.push(`missing ${category}: ${diff.missing.slice(0, 5).join(", ")}`);
      }
      if (diff.unexpected.length > 0) {
        parts.push(`unexpected ${category}: ${diff.unexpected.slice(0, 5).join(", ")}`);
      }
      if (diff.mismatched.length > 0) {
        parts.push(`mismatched ${category}: ${diff.mismatched.slice(0, 5).join(", ")}`);
      }

      return parts;
    });

    const details = fragments.slice(0, 8).join("; ");
    const suffix = fragments.length > 8 ? "; additional differences truncated" : "";

    return details
      ? `Target validation detected schema or data drift: ${details}${suffix}`
      : "Target validation detected schema or data drift";
  }

  private async captureSnapshot(
    label: "source" | "target",
    connectionString: string
  ): Promise<DatabaseSnapshot> {
    try {
      const snapshot = await this.provider.snapshot(connectionString, this.config.managedSchemas);
      this.assertManagedSchemasPresent(snapshot, label);

      this.logger.info({
        category: "snapshot",
        message: `Captured ${label} schema snapshot`,
        stage: label === "source" ? "source_snapshot" : "target_validation",
        details: {
          target: label,
          managedSchemas: snapshot.managedSchemas,
          summary: summarizeSnapshot(snapshot),
          hash: createSnapshotHash(snapshot)
        },
        source: "database-snapshot"
      });

      return snapshot;
    } catch (error) {
      if (error instanceof BackupOperationError) {
        throw error;
      }

      throw new BackupOperationError(
        label === "source" ? "DUMP_VALIDATION_FAILED" : "TARGET_VALIDATION_FAILED",
        label === "source" ? "source_snapshot" : "target_validation",
        `Failed to inspect ${label} database metadata: ${sanitizeErrorMessage(error)}`
      );
    }
  }

  private assertManagedSchemasPresent(snapshot: DatabaseSnapshot, label: "source" | "target"): void {
    const missingSchemas = snapshot.managedSchemas.filter((schema) => !snapshot.schemas.includes(schema));

    if (missingSchemas.length === 0) {
      return;
    }

    throw new BackupOperationError(
      label === "source" ? "DUMP_SCHEMA_MISSING" : "TARGET_VALIDATION_FAILED",
      label === "source" ? "source_snapshot" : "target_validation",
      `${label} database is missing managed schemas: ${missingSchemas.join(", ")}`
    );
  }
}
