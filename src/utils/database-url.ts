export interface PostgresConnectionDetails {
  database: string;
  environment: NodeJS.ProcessEnv;
}

export function parsePostgresConnection(connectionString: string): PostgresConnectionDetails {
  const url = new URL(connectionString);
  const database = url.pathname.replace(/^\//, "");

  if (!database) {
    throw new Error("Database name is missing in the PostgreSQL URL");
  }

  const environment: NodeJS.ProcessEnv = {
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGDATABASE: decodeURIComponent(database)
  };

  if (url.password) {
    environment.PGPASSWORD = decodeURIComponent(url.password);
  }

  for (const [key, value] of url.searchParams.entries()) {
    if (key.toLowerCase() === "sslmode") {
      environment.PGSSLMODE = value;
    }
  }

  return {
    database: decodeURIComponent(database),
    environment
  };
}
