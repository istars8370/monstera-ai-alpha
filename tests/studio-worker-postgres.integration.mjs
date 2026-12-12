import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { getPool } from "../db/pool.ts";
import { submitMockGeneration } from "../lib/studio/mock-generation.ts";

const port = Number(process.env.STUDIO_CLI_TEST_PG_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, "Set the disposable PostgreSQL port");
const connection = {
  host: "127.0.0.1", port, user: "integration_user", password: "ephemeral_only", ssl: false,
  connectionTimeoutMillis: 6000, statement_timeout: 20000,
};
const database = "studio_cli_" + randomUUID().replaceAll("-", "");
const balance = 30_000;
const prompt = "Synthetic worker integration fixture";
const children = new Set();

function startWorker() {
  const child = spawn(process.execPath, [
    "--experimental-transform-types", "--experimental-loader",
    "./scripts/studio-worker-loader.mjs", "./scripts/studio-mock-worker.mjs",
  ], {
    env: {
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: "test",
      DATABASE_URL: process.env.DATABASE_URL,
      MONSTERA_STUDIO_MOCK_ENABLED: "true",
      MONSTERA_MAX_OUTPUT_TOKENS: "512",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.on("error", (error) => { stderr += error.code; });
  const done = new Promise((resolve) => child.once("close", (code, signal) => {
    clearTimeout(timer);
    children.delete(child);
    resolve({ code, signal, stdout, stderr });
  }));
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  return { child, done };
}

async function report(worker) {
  const { code, stdout, stderr } = await worker.done;
  assert.equal(code, 0, stderr);
  const summary = JSON.parse(stdout);
  assert.equal(summary.mockOnly, true);
  return summary;
}

async function snapshot(db, id) {
  const { rows } = await db.query(
    `SELECT j.status, j.attempt_count, j.lease_token, j.lease_until > clock_timestamp() AS lease_live,
     j.result_text, j.usage_in_tokens, j.usage_out_tokens, l.id AS ledger_id, l.idem_key,
     l.status AS ledger_status, l.reserved_amount, l.settled_amount, l.in_tokens, l.out_tokens,
     c.balance, c.reserved, c.image_balance, c.video_balance
     FROM studio_jobs j JOIN usage_ledger l ON l.id = j.ledger_id
     JOIN credits c ON c.user_id = j.user_id WHERE j.id = $1`, [id],
  );
  assert.equal(rows.length, 1);
  return rows[0];
}

async function waitForClaim(db, id) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const state = await snapshot(db, id);
    if (state.status === "running") return state;
    await delay(100);
  }
  assert.fail("Worker did not persist a lease");
}

async function lockRegistry(db) {
  const lock = await db.connect();
  await lock.query("BEGIN");
  await lock.query("LOCK TABLE model_registry IN ACCESS EXCLUSIVE MODE");
  return async () => {
    try { await lock.query("ROLLBACK"); } finally { lock.release(); }
  };
}

async function expireLease(db, id) {
  await db.query("UPDATE studio_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1", [id]);
}

test("real Studio CLI on fresh native PostgreSQL", { timeout: 100_000 }, async (t) => {
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  try {
    // The randomized database is always newly created with the disposable test account.
    await admin.query('CREATE DATABASE "' + database + '"');
  } finally {
    await admin.end();
  }
  const db = new pg.Pool({ ...connection, database });
  process.env.NODE_ENV = "test";
  process.env.MONSTERA_STUDIO_MOCK_ENABLED = "true";
  process.env.DATABASE_URL = `postgresql://integration_user:ephemeral_only@127.0.0.1:${port}/${database}`;
  process.env.MONSTERA_MAX_OUTPUT_TOKENS = "512";
  const model = randomUUID();
  process.env.MONSTERA_STUDIO_TEXT_CREDIT_PRICES_JSON = JSON.stringify([{
    modelId: model, provider: "openai", upstreamId: "ci-offline-model",
    inputCreditsPerMillionTokens: 1_000_000, outputCreditsPerMillionTokens: 2_000_000,
    reviewedAt: new Date().toISOString(),
  }]);

  async function submit() {
    const user = randomUUID();
    const requestId = randomUUID();
    await db.query("INSERT INTO users(id,email) VALUES ($1,$2)", [user, user + "@example.invalid"]);
    await db.query("INSERT INTO credits(user_id,balance,image_balance,video_balance) VALUES ($1,$2,5,7)", [user,balance]);
    const input = { requestId: requestId.toUpperCase(), modelId: model.toUpperCase(),
      modality: "text", prompt, maxTokens: 128, consentExternal: true };
    const job = await submitMockGeneration(user, "free", input);
    return { user, requestId, id: job.job.id, reserved: job.maximumReservedCredits, input };
  }

  try {
    const { entries } = JSON.parse(await readFile("db/migrations/meta/_journal.json", "utf8"));
    for (const { tag } of entries) await db.query(await readFile(`db/migrations/${tag}.sql`, "utf8"));
    await db.query(
      `INSERT INTO model_registry(id,provider,upstream_id,ctx,price_in,price_out,enabled)
       VALUES ($1,'openai','ci-offline-model',131072,0,0,true)`, [model],
    );

    await t.test("hard kill after claim, restart concurrently, settle once and refuse replay", async () => {
      const job = await submit();
      const queued = await snapshot(db, job.id);
      assert.equal(queued.idem_key, job.requestId);
      assert.equal(queued.reserved, job.reserved);
      await assert.rejects(submitMockGeneration(job.user, "free", {
        ...job.input, requestId: job.requestId,
      }), { status: 409 });

      const unlock = await lockRegistry(db);
      try {
        const first = startWorker();
        const claimed = await waitForClaim(db, job.id);
        assert.equal(claimed.attempt_count, 1);
        assert.ok(claimed.lease_token && claimed.lease_live);
        assert.equal(claimed.ledger_status, "held");
        assert.equal((await report(startWorker())).jobStatus, "none");
        assert.equal(first.child.kill("SIGKILL"), true);
        assert.equal((await first.done).signal, "SIGKILL");
      } finally {
        await unlock();
      }
      await expireLease(db, job.id);
      const summaries = await Promise.all([report(startWorker()), report(startWorker())]);
      assert.deepEqual(summaries.map((x) => x.jobStatus).sort(), ["none","succeeded"]);
      assert.equal(summaries.reduce((n, x) => n + x.recovered.requeued, 0), 1);

      const settled = await snapshot(db, job.id);
      assert.equal(settled.ledger_id, queued.ledger_id);
      assert.equal(settled.status, "succeeded");
      assert.equal(settled.ledger_status, "settled");
      assert.equal(settled.attempt_count, 2);
      assert.equal(settled.lease_token, null);
      assert.match(settled.result_text, /^\[MOCK /);
      assert.ok(settled.in_tokens > 0 && settled.out_tokens > 0);
      assert.equal(settled.in_tokens, settled.usage_in_tokens);
      assert.equal(settled.out_tokens, settled.usage_out_tokens);
      assert.equal(settled.settled_amount, settled.in_tokens + 2 * settled.out_tokens);
      assert.equal(settled.balance, balance - settled.settled_amount);
      assert.equal(settled.reserved, 0);
      assert.equal(settled.image_balance, 5);
      assert.equal(settled.video_balance, 7);
      assert.equal((await report(startWorker())).jobStatus, "none");
      assert.deepEqual(await snapshot(db, job.id), settled);
      const { rows } = await db.query("SELECT count(*)::int AS count FROM usage_ledger WHERE user_id=$1", [job.user]);
      assert.equal(rows[0].count, 1);
    });

    await t.test("expired worker is fenced before recovery; expired hold is released", async () => {
      const job = await submit();
      const unlock = await lockRegistry(db);
      let stale;
      try {
        stale = startWorker();
        await waitForClaim(db, job.id);
        await expireLease(db, job.id);
      } finally {
        await unlock();
      }
      const rejected = await stale.done;
      assert.equal(rejected.code, 1);
      assert.match(rejected.stderr, /STUDIO_MOCK_WORKER_FAILED/);
      assert.equal(rejected.stdout, "");
      const held = await snapshot(db, job.id);
      assert.equal(held.status, "running");
      assert.equal(held.ledger_status, "held");
      assert.equal(held.settled_amount, 0);
      assert.equal(held.balance, balance);
      assert.equal(held.reserved, job.reserved);

      await db.query("UPDATE usage_ledger SET reserved_until=clock_timestamp()-interval '1 second' WHERE id=$1", [held.ledger_id]);
      const reclaimed = await report(startWorker());
      assert.equal(reclaimed.reclaimed, 1);
      assert.equal(reclaimed.jobStatus, "none");
      const state = await snapshot(db, job.id);
      assert.equal(state.status, "reclaimed");
      assert.equal(state.ledger_status, "reclaimed");
      assert.equal(state.lease_token, null);
      assert.equal(state.lease_live, null);
      assert.equal(state.balance, balance);
      assert.equal(state.reserved, 0);
    });

    await t.test("legacy mixed-case key blocks a second job and model drift releases the hold without a charge", async () => {
      const job = await submit();
      const { ledger_id: ledgerId } = await snapshot(db, job.id);
      await db.query("UPDATE usage_ledger SET idem_key=$1 WHERE id=$2", [job.requestId.toUpperCase(), ledgerId]);
      await assert.rejects(submitMockGeneration(job.user, "free", {
        ...job.input, requestId: job.requestId,
      }), { status: 409 });

      await db.query("UPDATE model_registry SET upstream_id='changed-ci-model' WHERE id=$1", [model]);
      const statuses = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        statuses.push((await report(startWorker())).jobStatus);
      }
      assert.deepEqual(statuses, ["queued", "queued", "failed"]);
      const state = await snapshot(db, job.id);
      assert.equal(state.ledger_id, ledgerId);
      assert.equal(state.ledger_status, "settled");
      assert.equal(state.settled_amount, 0);
      assert.equal(state.result_text, null);
      assert.equal(state.balance, balance);
      assert.equal(state.reserved, 0);
      const { rows } = await db.query("SELECT count(*)::int AS count FROM usage_ledger WHERE user_id=$1", [job.user]);
      assert.equal(rows[0].count, 1);
    });
  } finally {
    await Promise.all([...children].map((child) => new Promise((resolve) => {
      child.once("close", resolve);
      child.kill("SIGKILL");
    })));
    await Promise.all([getPool().end(), db.end()]);
  }
});
