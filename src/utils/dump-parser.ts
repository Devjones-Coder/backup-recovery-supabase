export interface DumpSchemaSummary {
  schema: string;
  objectCount: number;
}

export function parseRestoreListSchemas(listing: string): DumpSchemaSummary[] {
  const counts = new Map<string, number>();
  const lines = listing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.startsWith(";"));

  for (const line of lines) {
    const schema =
      line.match(/SCHEMA\s+-\s+("?)([A-Za-z_][A-Za-z0-9_]*)\1/i)?.[2]?.toLowerCase() ??
      line.match(/\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\.)/)?.[1]?.toLowerCase();

    if (!schema) {
      continue;
    }

    const current = counts.get(schema) ?? 0;
    counts.set(schema, current + 1);
  }

  return [...counts.entries()].map(([schema, objectCount]) => ({
    schema,
    objectCount
  }));
}
