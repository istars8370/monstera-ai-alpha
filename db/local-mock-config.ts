/** Native PostgreSQL is available only for explicitly opted-in local Studio mock work. */
export function localMockDatabaseConfig(env: NodeJS.ProcessEnv = process.env) {
  if ((env.NODE_ENV !== "development" && env.NODE_ENV !== "test") ||
    env.MONSTERA_STUDIO_MOCK_ENABLED !== "true" || !env.DATABASE_URL) return null;

  try {
    const url = new URL(env.DATABASE_URL);
    const host = url.hostname === "[::1]" ? "::1" :
      url.hostname === "localhost" ? "127.0.0.1" : url.hostname;
    const database = decodeURIComponent(url.pathname.slice(1));
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (!["postgresql:", "postgres:"].includes(url.protocol) ||
      (host !== "127.0.0.1" && host !== "::1") ||
      url.href.includes("?") || url.href.includes("#") ||
      !/^[A-Za-z0-9_-]+$/.test(database) || !user || !password ||
      user.includes("\0") || password.includes("\0") || url.port === "0") return null;

    // Pin the connection parameters. The original URI is never handed to pg.
    return { host, port: Number(url.port || "5432"), database, user, password, ssl: false };
  } catch {
    return null;
  }
}
