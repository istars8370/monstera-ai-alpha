import { Pool, neonConfig } from "@neondatabase/serverless";
import pg from "pg";
import WebSocket from "ws";
import { localMockDatabaseConfig } from "./local-mock-config";

// Interactive Neon transactions require WebSocket transport. Keep credentials server-side.
neonConfig.webSocketConstructor = WebSocket;

export function validateDatabaseUrl(value: string | undefined, production = false): string {
  if (!value) throw new Error("DATABASE_URL_NOT_CONFIGURED");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("INVALID_DATABASE_URL"); }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname ||
      !parsed.username || !parsed.password || !parsed.pathname || parsed.pathname === "/" ||
      parsed.hash) throw new Error("INVALID_DATABASE_URL");
  if (production && !["require", "verify-ca", "verify-full"].includes(
    parsed.searchParams.get("sslmode") ?? "",
  )) {
    throw new Error("DATABASE_TLS_REQUIRED");
  }
  return value;
}

interface DatabaseQuery {
  query<Row>(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export interface DatabaseClient extends DatabaseQuery {
  release(): void;
}

interface DatabasePool extends DatabaseQuery {
  connect(): Promise<DatabaseClient>;
  end(): Promise<void>;
}

let pool: DatabasePool | undefined;
export function getPool(): DatabasePool {
  if (!pool) {
    const options = { max: 5, connectionTimeoutMillis: 6000, idleTimeoutMillis: 30000 };
    const local = localMockDatabaseConfig();
    pool = local ? new pg.Pool({ ...options, ...local }) : new Pool({
      ...options,
      connectionString: validateDatabaseUrl(process.env.DATABASE_URL, process.env.NODE_ENV === "production"),
    });
  }
  return pool;
}
