import { requireMockStudio } from "../lib/studio/mock-gate.ts";
import { StudioInputError } from "../lib/studio/workflow.ts";
import { runMockWorkerTick } from "../lib/studio/mock-worker.ts";
import { getPool } from "../db/pool.ts";

async function main() {
  requireMockStudio();
  const pool = getPool();
  try {
    const result = await runMockWorkerTick();
    console.info(JSON.stringify({
      mockOnly: true,
      recovered: result.recovered,
      reclaimed: result.reclaimed,
      jobStatus: result.result?.status ?? "none",
      jobProcessed: result.result !== null,
    }));
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  // Do not print connection diagnostics or private job data.
  console.error(error instanceof StudioInputError && error.status === 501
    ? error.message : "STUDIO_MOCK_WORKER_FAILED");
  process.exitCode = 1;
}
