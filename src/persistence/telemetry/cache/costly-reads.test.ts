import { describe, expect, test } from "bun:test";
import { CostlyReads, readKey } from "./costly-reads.js";

describe("CostlyReads", () => {
  const setup = (cost: number) => {
    let clock = 0;
    let runs = 0;
    const reads = new CostlyReads(() => clock);
    return { run: (key = "k") => reads.run(key, async () => { clock += cost; return ++runs; }), advance: (ms: number) => { clock += ms; } };
  };

  test("a slow read rests for fifty times its cost", async () => {
    const { run, advance } = setup(1_000);
    expect(await run()).toBe(1);
    advance(49_000);
    expect(await run()).toBe(1);
    expect(await run("other")).toBe(2);
    advance(2_000);
    expect(await run()).toBe(3);
  });

  test("quick reads are never reused", async () => {
    const { run } = setup(5);
    expect(await run()).toBe(1);
    await Promise.resolve();
    expect(await run()).toBe(2);
  });

  test("failures are not kept", async () => {
    const reads = new CostlyReads();
    await expect(reads.run("k", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await reads.run("k", async () => 1)).toBe(1);
  });

  test("a moving window keeps its key; other filters do not share it", () => {
    const from = (ms: number): string => new Date(Date.now() - ms).toISOString();
    expect(readKey("a", { from: from(3_600_000) })).toBe(readKey("a", { from: from(3_600_500) }));
    expect(readKey("a", { from: from(3_600_000) })).not.toBe(readKey("a", { from: from(7_200_000) }));
    expect(readKey("a", { from: from(3_600_000), to: from(0) })).not.toBe(readKey("a", { from: from(3_600_000) }));
  });
});
