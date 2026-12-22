import type { ModelTestResult } from "./model-status.js";

/** Live tests of the rebranded models, shown on the model status board. */
export interface ModelTests {
  /** Starts a background round when the last one is older than the refresh age; never waits for it. */
  refresh(): void;
  /** Latest result per customer-facing model id. */
  results(): ReadonlyMap<string, ModelTestResult>;
}

/** One rebranded model: the name customers see and the real `provider/model` behind it. */
export interface TestTarget {
  readonly id: string;
  readonly target: string;
}

/**
 * Builds the tester. A round sends one small request to every rebranded model, a few at a time.
 *
 * @param input Targets to test, the test call, and timing.
 * @returns The tester.
 */
export function createModelTests(input: {
  readonly targets: () => readonly TestTarget[];
  /** Sends one test request; resolves true when the model answered. */
  readonly test: (provider: string, model: string) => Promise<boolean>;
  readonly maxAgeMs?: number;
  readonly concurrency?: number;
  readonly now?: () => number;
}): ModelTests {
  const maxAgeMs = input.maxAgeMs ?? 5 * 60_000;
  const concurrency = Math.max(1, input.concurrency ?? 3);
  const now = input.now ?? Date.now;
  let results = new Map<string, ModelTestResult>();
  let startedAt = Number.NEGATIVE_INFINITY;
  let running = false;

  const one = async (entry: TestTarget): Promise<readonly [string, ModelTestResult] | null> => {
    const slash = entry.target.indexOf("/");
    if (slash <= 0 || slash === entry.target.length - 1) return null;
    const began = now();
    const ok = await input.test(entry.target.slice(0, slash), entry.target.slice(slash + 1)).catch(() => false);
    return [entry.id, { ok, latencyMs: now() - began, at: now() }];
  };

  const round = async (): Promise<void> => {
    const queue = [...input.targets()];
    const next = new Map<string, ModelTestResult>();
    const worker = async (): Promise<void> => {
      for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
        const result = await one(entry);
        if (result !== null) next.set(result[0], result[1]);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    results = next;
  };

  return {
    refresh() {
      if (running || now() - startedAt < maxAgeMs) return;
      running = true;
      startedAt = now();
      void round()
        .catch((error: unknown) => console.warn(`[telegram] model tests failed: ${String(error)}`))
        .finally(() => {
          running = false;
        });
    },
    results: () => results,
  };
}
