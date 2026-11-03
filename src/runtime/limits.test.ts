import { describe, expect, test } from "bun:test";

/** Re-imports limits.ts with a clean module cache so env changes are read again. */
async function loadTimeouts(env: Record<string, string | undefined>): Promise<{ connectMs: number; firstByteMs: number }> {
  const saved = { connect: Bun.env.CARTETHYIA_CONNECT_TIMEOUT_MS, firstByte: Bun.env.CARTETHYIA_FIRST_BYTE_TIMEOUT_MS };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete Bun.env[key];
    else Bun.env[key] = value;
  }
  try {
    const mod = (await import(`./limits.ts?case=${Math.random()}`)) as typeof import("./limits.js");
    return { ...mod.upstreamTimeouts };
  } finally {
    if (saved.connect === undefined) delete Bun.env.CARTETHYIA_CONNECT_TIMEOUT_MS;
    else Bun.env.CARTETHYIA_CONNECT_TIMEOUT_MS = saved.connect;
    if (saved.firstByte === undefined) delete Bun.env.CARTETHYIA_FIRST_BYTE_TIMEOUT_MS;
    else Bun.env.CARTETHYIA_FIRST_BYTE_TIMEOUT_MS = saved.firstByte;
  }
}

describe("upstream failover waits", () => {
  test("default to a fast connect failover and a generous first-byte wait", async () => {
    const timeouts = await loadTimeouts({ CARTETHYIA_CONNECT_TIMEOUT_MS: undefined, CARTETHYIA_FIRST_BYTE_TIMEOUT_MS: undefined });
    expect(timeouts).toEqual({ connectMs: 10_000, firstByteMs: 30_000 });
  });

  test("honour env overrides within bounds", async () => {
    const timeouts = await loadTimeouts({ CARTETHYIA_CONNECT_TIMEOUT_MS: "8000", CARTETHYIA_FIRST_BYTE_TIMEOUT_MS: "45000" });
    expect(timeouts).toEqual({ connectMs: 8_000, firstByteMs: 45_000 });
  });

  test("clamp values that would fail every request or hang buyers", async () => {
    const low = await loadTimeouts({ CARTETHYIA_CONNECT_TIMEOUT_MS: "1", CARTETHYIA_FIRST_BYTE_TIMEOUT_MS: "1" });
    expect(low).toEqual({ connectMs: 2_000, firstByteMs: 5_000 });
    const high = await loadTimeouts({ CARTETHYIA_CONNECT_TIMEOUT_MS: "999999999", CARTETHYIA_FIRST_BYTE_TIMEOUT_MS: "999999999" });
    expect(high).toEqual({ connectMs: 60_000, firstByteMs: 300_000 });
  });

  test("ignore non-numeric values", async () => {
    const timeouts = await loadTimeouts({ CARTETHYIA_CONNECT_TIMEOUT_MS: "fast", CARTETHYIA_FIRST_BYTE_TIMEOUT_MS: "" });
    expect(timeouts.connectMs).toBe(10_000);
  });
});
