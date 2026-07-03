export interface DatabaseColumnSnapshot {
  schema: string;
  table: string;
  column: string;
  ordinalPosition: number;
  dataType: string;
  nullable: boolean;
  defaultValue?: string | null;
  identity?: string | null;
}

export interface DatabaseTableSnapshot {
  schema: string;
  table: string;
}

export interface DatabaseViewSnapshot {
  schema: string;
  name: string;
  definition: string;
}

export interface DatabaseIndexSnapshot {
  schema: string;
  table: string;
  name: string;
  definition: string;
}

export interface DatabaseConstraintSnapshot {
  schema: string;
  table: string;
  name: string;
  constraintType: string;
  definition: string;
}

export interface DatabaseFunctionSnapshot {
  schema: string;
  name: string;
  identityArguments: string;
  definition: string;
}

export interface DatabaseTriggerSnapshot {
  schema: string;
  table: string;
  name: string;
  definition: string;
}

export interface DatabasePolicySnapshot {
  schema: string;
  table: string;
  name: string;
  permissive: string;
  roles: string[];
  command: string;
  usingExpression?: string | null;
  withCheckExpression?: string | null;
}

export interface DatabaseSequenceSnapshot {
  schema: string;
  name: string;
  startValue: string;
  minValue: string;
  maxValue: string;
  incrementBy: string;
  cacheSize: string;
  cycle: string;
  lastValue: string;
}

export interface DatabaseRowCountSnapshot {
  schema: string;
  table: string;
  rowCount: string;
}

export interface DatabaseSnapshot {
  capturedAt: string;
  managedSchemas: string[];
  schemas: string[];
  tables: DatabaseTableSnapshot[];
  columns: DatabaseColumnSnapshot[];
  views: DatabaseViewSnapshot[];
  materializedViews: DatabaseViewSnapshot[];
  indexes: DatabaseIndexSnapshot[];
  constraints: DatabaseConstraintSnapshot[];
  functions: DatabaseFunctionSnapshot[];
  triggers: DatabaseTriggerSnapshot[];
  policies: DatabasePolicySnapshot[];
  sequences: DatabaseSequenceSnapshot[];
  rowCounts: DatabaseRowCountSnapshot[];
}

export type DatabaseValidationCategory =
  | "schemas"
  | "tables"
  | "columns"
  | "views"
  | "materializedViews"
  | "indexes"
  | "constraints"
  | "functions"
  | "triggers"
  | "policies"
  | "sequences"
  | "rowCounts";

export interface DatabaseValidationCategoryDiff {
  missing: string[];
  unexpected: string[];
  mismatched: string[];
}

export type DatabaseValidationDiff = Record<
  DatabaseValidationCategory,
  DatabaseValidationCategoryDiff
>;

export interface DatabaseValidationReport {
  matched: boolean;
  managedSchemas: string[];
  sourceHash: string;
  targetHash: string;
  summary: {
    sourceObjects: number;
    targetObjects: number;
    totalCategories: number;
    categoriesWithDifferences: number;
    totalDifferences: number;
  };
  categories: DatabaseValidationDiff;
}

export interface BackupManifest {
  version: number;
  cycleId: string;
  filename: string;
  managedSchemas: string[];
  createdAt: string;
  updatedAt: string;
  status: "validated" | "restored" | "restore_failed";
  checksum?: string;
  sizeBytes?: number;
  dumpDurationMs?: number;
  restoreDurationMs?: number;
  correctionPasses: number;
  dumpValidation: {
    schemaCounts: Record<string, number>;
    listingHash: string;
  };
  sourceSnapshot: DatabaseSnapshot;
  targetSnapshot?: DatabaseSnapshot;
  validationReports: DatabaseValidationReport[];
  lastSuccessfulRestoreAt?: string;
  error?: {
    code?: string;
    stage: string;
    message: string;
    at: string;
  };
}
