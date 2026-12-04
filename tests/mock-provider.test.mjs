import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MOCK_MODEL_ID, MockProviderAdapter } from "../lib/providers/mock.ts";
import { ModelRouter, RouterError } from "../lib/router.ts";

const requestMessages = [
  { role: "user", content: "안녕하세요, MONSTERA 🌿" },
  { role: "assistant", content: "이전 응답입니다." },
  { role: "user", content: "두 번째 질문입니다." },
];

const registryRows = new Map([
  ["mock-enabled", { id: "mock-enabled", provider: "mock", upstreamId: MOCK_MODEL_ID, tierMin: "free", enabled: true }],
  ["mock-locked", { id: "mock-locked", provider: "mock", upstreamId: MOCK_MODEL_ID, tierMin: "studio", enabled: true }],
  ["mock-disabled", { id: "mock-disabled", provider: "mock", upstreamId: MOCK_MODEL_ID, tierMin: "free", enabled: false }],
  ["other-provider", { id: "other-provider", provider: "other", upstreamId: "other-model", tierMin: "free", enabled: true }],
]);

const registry = {
  async findEnabled(id) {
    return registryRows.get(id) ?? null;
  },
};

async function collect(iterable) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

test("MockProviderAdapter implements listing and healthy status without an AI model", async () => {
  const adapter = new MockProviderAdapter();
  assert.deepEqual(await adapter.listModels(), [{
    id: MOCK_MODEL_ID,
    name: "MONSTERA Deterministic Mock (not an AI model)",
  }]);
  assert.deepEqual(await adapter.healthCheck(), { healthy: true, latencyMs: 0 });
  assert.match((await adapter.listModels())[0].name, /not an AI model/);
});

test("MockProviderAdapter streams deterministic UTF-8 deltas, synthetic usage, then done", async () => {
  const adapter = new MockProviderAdapter();
  const first = await collect(adapter.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages }));
  const second = await collect(adapter.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages }));

  assert.deepEqual(first, second);
  assert.ok(first.length > 3, "response is split into multiple deltas");
  assert.ok(first.slice(0, -2).every(chunk => chunk.type === "delta" && typeof chunk.text === "string"));
  assert.deepEqual(first.at(-2), {
    type: "usage",
    usage: {
      inputTokens: Math.ceil(Array.from(requestMessages.map(message => message.content).join("")).length / 4),
      outputTokens: Math.ceil(Array.from(first.slice(0, -2).map(chunk => chunk.text).join("")).length / 4),
    },
  });
  assert.deepEqual(first.at(-1), { type: "done" });

  const text = first.slice(0, -2).map(chunk => chunk.text).join("");
  assert.ok(text.includes("1. user: 안녕하세요, MONSTERA 🌿"));
  assert.ok(text.indexOf("1. user:") < text.indexOf("2. assistant:"));
  assert.ok(text.indexOf("2. assistant:") < text.indexOf("3. user:"));
  assert.match(text, /not AI-generated/);
});

test("MockProviderAdapter rejects unknown model IDs and malformed request messages", async () => {
  const adapter = new MockProviderAdapter();
  await assert.rejects(collect(adapter.chatStream({ model: "real-or-unknown-model", messages: requestMessages })), /MOCK_MODEL_NOT_FOUND/);
  await assert.rejects(collect(adapter.chatStream({
    model: MOCK_MODEL_ID,
    messages: [{ role: "tool", content: "not in ChatMessage contract" }],
  })), /MOCK_INVALID_MESSAGES/);
});

test("MockProviderAdapter reports injected connection failure", async () => {
  const adapter = new MockProviderAdapter({ scenario: "connection-failure" });
  assert.deepEqual(await adapter.healthCheck(), { healthy: false, latencyMs: 0 });
  await assert.rejects(collect(adapter.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages })), /MOCK_CONNECTION_FAILED/);
});

test("MockProviderAdapter supports injected delay and rejects pre-first-chunk failures", async () => {
  const delayed = new MockProviderAdapter({ scenario: "delayed-response", delayMs: 5 });
  assert.deepEqual((await collect(delayed.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages }))).at(-1), { type: "done" });

  const failed = new MockProviderAdapter({ scenario: "before-first-chunk-failure" });
  await assert.rejects(collect(failed.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages })), /MOCK_PRE_FIRST_CHUNK_FAILURE/);
});

test("MockProviderAdapter fails closed for mid-stream and malformed fixture scenarios", async () => {
  const stream = new MockProviderAdapter({ scenario: "mid-stream-failure" }).chatStream({
    model: MOCK_MODEL_ID,
    messages: requestMessages,
  });
  const iterator = stream[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value.type, "delta");
  await assert.rejects(iterator.next(), /MOCK_STREAM_FAILURE/);
  assert.deepEqual(await iterator.next(), { value: undefined, done: true });

  const malformed = new MockProviderAdapter({ scenario: "malformed-stream-fixture" });
  await assert.rejects(collect(malformed.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages })), /MOCK_INVALID_STREAM_FIXTURE/);
});

test("MockProviderAdapter handles abort before start and during a delayed response", async () => {
  const beforeStart = new AbortController();
  beforeStart.abort();
  const direct = new MockProviderAdapter().chatStream({
    model: MOCK_MODEL_ID,
    messages: requestMessages,
    signal: beforeStart.signal,
  });
  await assert.rejects(direct[Symbol.asyncIterator]().next(), /MOCK_ABORTED/);

  const duringDelay = new AbortController();
  const delayed = new MockProviderAdapter({ scenario: "delayed-response", delayMs: 1_000 });
  const pending = delayed.chatStream({ model: MOCK_MODEL_ID, messages: requestMessages, signal: duringDelay.signal })[Symbol.asyncIterator]();
  const firstChunk = pending.next();
  const abortTimer = setTimeout(() => duringDelay.abort(), 10);
  try {
    await assert.rejects(firstChunk, /MOCK_ABORTED/);
  } finally {
    clearTimeout(abortTimer);
  }
  assert.deepEqual(await pending.next(), { value: undefined, done: true });
});

test("MockProviderAdapter stops after cancellation during streaming", async () => {
  const controller = new AbortController();
  const iterator = new MockProviderAdapter().chatStream({
    model: MOCK_MODEL_ID,
    messages: requestMessages,
    signal: controller.signal,
  })[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value.type, "delta");
  controller.abort();
  await assert.rejects(iterator.next(), /MOCK_ABORTED/);
  assert.deepEqual(await iterator.next(), { value: undefined, done: true });
});

test("ModelRouter enforces registry, enabled state, and tier before invoking MockProviderAdapter", async () => {
  let adapterCalls = 0;
  const adapter = new MockProviderAdapter();
  const countedAdapter = {
    async listModels() { return adapter.listModels(); },
    async healthCheck() { return adapter.healthCheck(); },
    async *chatStream(request) {
      adapterCalls++;
      yield* adapter.chatStream(request);
    },
  };
  const router = new ModelRouter(registry, { mock: countedAdapter });

  await assert.rejects(collect(router.chatStream({ modelId: "missing", tier: "free", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "MODEL_NOT_FOUND");
  await assert.rejects(collect(router.chatStream({ modelId: "mock-disabled", tier: "free", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "MODEL_NOT_FOUND");
  await assert.rejects(collect(router.chatStream({ modelId: "mock-locked", tier: "creator", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "TIER_FORBIDDEN");
  assert.equal(adapterCalls, 0);
});

test("ModelRouter streams MockProviderAdapter chunks in order and reports usage", async () => {
  const router = new ModelRouter(registry, { mock: new MockProviderAdapter() });
  const chunks = await collect(router.chatStream({ modelId: "mock-enabled", tier: "free", messages: requestMessages }));
  assert.ok(chunks.length > 3);
  assert.equal(chunks.at(-2).type, "usage");
  assert.deepEqual(chunks.at(-1), { type: "done" });
  assert.ok(chunks.slice(0, -2).every(chunk => chunk.type === "delta"));
});

test("ModelRouter does not call another provider when no fallback was requested", async () => {
  let otherProviderCalls = 0;
  const router = new ModelRouter(registry, {
    mock: new MockProviderAdapter({ scenario: "before-first-chunk-failure" }),
    other: { async *chatStream() { otherProviderCalls++; yield { type: "done" }; } },
  });

  await assert.rejects(collect(router.chatStream({ modelId: "mock-enabled", tier: "free", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "ALL_PROVIDERS_FAILED");
  assert.equal(otherProviderCalls, 0);
});

test("ModelRouter keeps its existing explicit pre-first-chunk fallback contract", async () => {
  let otherProviderCalls = 0;
  const router = new ModelRouter(registry, {
    mock: new MockProviderAdapter({ scenario: "before-first-chunk-failure" }),
    other: { async *chatStream() { otherProviderCalls++; yield { type: "delta", text: "explicit backup" }; yield { type: "done" }; } },
  });
  const chunks = await collect(router.chatStream({
    modelId: "mock-enabled",
    fallbackModelId: "other-provider",
    tier: "free",
    messages: requestMessages,
  }));
  assert.deepEqual(chunks, [{ type: "delta", text: "explicit backup" }, { type: "done" }]);
  assert.equal(otherProviderCalls, 1);
});

test("ModelRouter preserves pre-first and post-first failure boundaries for the mock", async () => {
  const preFirst = new ModelRouter(registry, {
    mock: new MockProviderAdapter({ scenario: "malformed-stream-fixture" }),
  });
  await assert.rejects(collect(preFirst.chatStream({ modelId: "mock-enabled", tier: "free", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "ALL_PROVIDERS_FAILED");

  const midStream = new ModelRouter(registry, {
    mock: new MockProviderAdapter({ scenario: "mid-stream-failure" }),
  });
  const iterator = midStream.chatStream({ modelId: "mock-enabled", tier: "free", messages: requestMessages })[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.type, "delta");
  await assert.rejects(iterator.next(), error => error instanceof RouterError && error.code === "STREAM_INTERRUPTED");
});

test("ModelRouter timeout cancels a delayed mock and disposes its timer", async () => {
  const router = new ModelRouter(registry, {
    mock: new MockProviderAdapter({ scenario: "delayed-response", delayMs: 1_000 }),
  }, 10);
  const startedAt = Date.now();
  await assert.rejects(collect(router.chatStream({ modelId: "mock-enabled", tier: "free", messages: requestMessages })),
    error => error instanceof RouterError && error.code === "ALL_PROVIDERS_FAILED");
  assert.ok(Date.now() - startedAt < 500, "timeout aborts the wait instead of leaving its delay timer running");
});

test("MockProviderAdapter makes no network request and is absent from the production chat route", async t => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("NETWORK_BLOCKED_BY_TEST");
  };

  await collect(new MockProviderAdapter().chatStream({ model: MOCK_MODEL_ID, messages: requestMessages }));
  assert.equal(fetchCalls, 0);

  const adapterSource = await readFile(new URL("../lib/providers/mock.ts", import.meta.url), "utf8");
  assert.doesNotMatch(adapterSource, /\bfetch\s*\(|(?:node:)?(?:http|https|net|tls|ws)/i);
  const chatRoute = await readFile(new URL("../app/api/chat/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(chatRoute, /providers\/mock|MockProviderAdapter|\bmock\s*:/i);
});
