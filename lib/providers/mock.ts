import type {
  ChatMessage,
  ChatRequest,
  Chunk,
  HealthStatus,
  ModelInfo,
  ProviderAdapter,
} from "./types";

/** Stable test-only upstream model identifier; this is not an AI model. */
export const MOCK_MODEL_ID = "monstera-mock-chat-v1";

const MODELS: readonly ModelInfo[] = Object.freeze([
  Object.freeze({
    id: MOCK_MODEL_ID,
    name: "MONSTERA Deterministic Mock (not an AI model)",
  }),
]);

/**
 * Explicit fault injection for unit and contract tests only.
 * These options are not read from request data and are not registered by the
 * production chat route.
 */
export type MockProviderTestScenario =
  | "connection-failure"
  | "delayed-response"
  | "before-first-chunk-failure"
  | "mid-stream-failure"
  | "malformed-stream-fixture";

export interface MockProviderTestOptions {
  readonly scenario?: MockProviderTestScenario;
  /** Used only by the delayed-response test scenario. */
  readonly delayMs?: number;
}

const MAX_TEST_DELAY_MS = 5_000;
const DELTA_CODE_POINT_LIMIT = 24;

function assertRequestMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  if (!Array.isArray(messages)) throw new Error("MOCK_INVALID_MESSAGES");

  return messages.map(message => {
    if (!message || typeof message !== "object" ||
        (message.role !== "system" && message.role !== "user" && message.role !== "assistant") ||
        typeof message.content !== "string") {
      throw new Error("MOCK_INVALID_MESSAGES");
    }
    return { role: message.role, content: message.content };
  });
}

function abortError(): Error {
  return new Error("MOCK_ABORTED");
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    assertNotAborted(signal);
    return Promise.resolve();
  }
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function makeDeterministicReply(messages: readonly ChatMessage[]): string {
  const transcript = messages
    .map((message, index) => `${index + 1}. ${message.role}: ${message.content}`)
    .join("\n");
  return `Mock response (not AI-generated):\n${transcript}`;
}

function splitIntoDeltas(text: string): string[] {
  const codePoints = Array.from(text);
  const deltas: string[] = [];
  for (let index = 0; index < codePoints.length; index += DELTA_CODE_POINT_LIMIT) {
    deltas.push(codePoints.slice(index, index + DELTA_CODE_POINT_LIMIT).join(""));
  }
  return deltas;
}

function syntheticTokenCount(codePointCount: number): number {
  // A stable estimate for contract tests only; it is not provider usage.
  return Math.ceil(codePointCount / 4);
}

export class MockProviderAdapter implements ProviderAdapter {
  private readonly scenario: MockProviderTestScenario | undefined;
  private readonly delayMs: number;

  constructor(testOptions: MockProviderTestOptions = {}) {
    this.scenario = testOptions.scenario;
    this.delayMs = testOptions.delayMs ?? 50;
    if (!Number.isSafeInteger(this.delayMs) || this.delayMs < 0 || this.delayMs > MAX_TEST_DELAY_MS) {
      throw new Error("MOCK_INVALID_TEST_DELAY");
    }
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    return MODELS;
  }

  async healthCheck(): Promise<HealthStatus> {
    return {
      healthy: this.scenario !== "connection-failure",
      latencyMs: 0,
    };
  }

  async *chatStream(req: ChatRequest): AsyncIterable<Chunk> {
    if (req.model !== MOCK_MODEL_ID) throw new Error("MOCK_MODEL_NOT_FOUND");
    const messages = assertRequestMessages(req.messages);
    assertNotAborted(req.signal);

    if (this.scenario === "connection-failure") throw new Error("MOCK_CONNECTION_FAILED");
    if (this.scenario === "delayed-response") await waitWithAbort(this.delayMs, req.signal);
    assertNotAborted(req.signal);

    if (this.scenario === "before-first-chunk-failure") throw new Error("MOCK_PRE_FIRST_CHUNK_FAILURE");
    if (this.scenario === "malformed-stream-fixture") throw new Error("MOCK_INVALID_STREAM_FIXTURE");

    const reply = makeDeterministicReply(messages);
    const deltas = splitIntoDeltas(reply);
    for (let index = 0; index < deltas.length; index++) {
      assertNotAborted(req.signal);
      yield { type: "delta", text: deltas[index] };
      if (this.scenario === "mid-stream-failure" && index === 0) {
        throw new Error("MOCK_STREAM_FAILURE");
      }
    }

    assertNotAborted(req.signal);
    const inputCharacters = messages.reduce(
      (total, message) => total + Array.from(message.content).length,
      0,
    );
    yield {
      type: "usage",
      usage: {
        inputTokens: syntheticTokenCount(inputCharacters),
        outputTokens: syntheticTokenCount(Array.from(reply).length),
      },
    };
    assertNotAborted(req.signal);
    yield { type: "done" };
  }
}
