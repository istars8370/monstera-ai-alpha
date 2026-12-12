import test from "node:test";
import assert from "node:assert/strict";
import { validateDatabaseUrl, getPool } from "../db/pool.ts";
import { localMockDatabaseConfig } from "../db/local-mock-config.ts";

test("database preflight rejects missing or malformed URLs without leaking credentials", () => {
  for (const invalid of [
    undefined, "", "not-a-postgres-url", "https://user:pass@example.com/db",
    "postgresql://example.com/db", "postgresql://u:p@example.com/",
    "postgresql://u:p@example.com/db#fragment",
  ]) assert.throws(() => validateDatabaseUrl(invalid), /DATABASE_URL_NOT_CONFIGURED|INVALID_DATABASE_URL/);
});

test("database preflight permits isolated test URLs and enforces TLS in production", () => {
  const testUrl = "postgresql://disposable:test@localhost:5432/test_db";
  assert.equal(validateDatabaseUrl(testUrl, false), testUrl);
  assert.equal(validateDatabaseUrl("postgresql://demo:secret@example.neon.tech/db?sslmode=require", true),
    "postgresql://demo:secret@example.neon.tech/db?sslmode=require");
  assert.throws(() => validateDatabaseUrl(testUrl + "?sslmode=disable", true), /DATABASE_TLS_REQUIRED/);
  assert.throws(() => validateDatabaseUrl(testUrl, true), /DATABASE_TLS_REQUIRED/);
  assert.throws(() => validateDatabaseUrl(testUrl + "?sslmode=prefer", true), /DATABASE_TLS_REQUIRED/);
});

test("mock transport pins explicit loopback PostgreSQL parameters", () => {
  const config = (url, nodeEnv = "test") => localMockDatabaseConfig({
    NODE_ENV: nodeEnv, MONSTERA_STUDIO_MOCK_ENABLED: "true", DATABASE_URL: url,
  });
  assert.deepEqual(config("postgresql://fixture:p%40ss@localhost:5438/studio_test"), {
    host: "127.0.0.1", port: 5438, user: "fixture", password: "p@ss",
    database: "studio_test", ssl: false,
  });
  assert.equal(config("postgres://fixture:pass@[::1]/studio_test")?.host, "::1");
  for (const invalid of [
    "postgres://fixture:pass@remote.example/studio_test",
    "postgres://fixture:pass@127.0.0.1/studio_test?host=remote.example",
    "postgres://fixture:pass@127.0.0.1/studio_test#fragment",
    "postgres://fixture:pass@127.0.0.1/studio%2Ftest",
    "postgres://fixture:pass@127.0.0.1:0/studio_test",
  ]) assert.equal(config(invalid), null);
  assert.equal(config("postgres://fixture:pass@127.0.0.1/studio_test", "production"), null);
});

test("missing DB credentials fail before acquiring or querying any pool", () => {
  const before = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.throws(() => getPool(), /DATABASE_URL_NOT_CONFIGURED/);
  } finally {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
});
