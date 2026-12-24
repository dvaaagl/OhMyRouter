import { describe, expect, test } from "bun:test";
import { createAccountRepository } from "../../persistence/repositories/accounts.js";
import { createDrizzlePG } from "../../persistence/db.js";
import type { PostgresPool } from "../../persistence/pool.js";
import { recoverCall } from "../events/commit.js";

describe("routing reliability", () => {
  test("route snapshot cache is scoped and invalidates immediately", async () => {
    let queries = 0;
    const poolFn = async (strings: TemplateStringsArray) => {
      if (strings.join("").trimStart().startsWith("SELECT")) queries += 1;
      return [];
    };
    const pool = Object.assign(poolFn, {
      unsafe: (query: string) => ({
        async values() {
          if (query.trimStart().toLowerCase().startsWith("select")) queries += 1;
          return [];
        },
      }),
    }) as unknown as PostgresPool;
    const db = createDrizzlePG(pool);
    const first = createAccountRepository(db);
    const second = createAccountRepository(db);
    await first.getRouteSnapshot();
    const afterFirst = queries;
    await first.getRouteSnapshot();
    expect(queries).toBe(afterFirst);
    await second.getRouteSnapshot();
    expect(queries).toBe(afterFirst + 11);
    await second.getRouteSnapshot();
    expect(queries).toBe(afterFirst + 11);
    first.invalidateRouteSnapshot();
    await first.getRouteSnapshot();
    expect(queries).toBe(afterFirst + 22);
    await second.getRouteSnapshot();
    expect(queries).toBe(afterFirst + 22);
  });

  test("coalesces concurrent route snapshot cache misses", async () => {
    let queries = 0;
    const poolFn = async (strings: TemplateStringsArray) => {
      if (strings.join("").trimStart().startsWith("SELECT")) queries += 1;
      await Promise.resolve();
      return [];
    };
    const pool = Object.assign(poolFn, {
      unsafe: (query: string) => ({
        async values() {
          if (query.trimStart().toLowerCase().startsWith("select")) queries += 1;
          await Promise.resolve();
          return [];
        },
      }),
    }) as unknown as PostgresPool;
    const repo = createAccountRepository(createDrizzlePG(pool));

    const [first, second] = await Promise.all([
      repo.getRouteSnapshot(),
      repo.getRouteSnapshot(),
    ]);

    expect(first).toBe(second);
    expect(queries).toBe(11);
  });

  test("a refresh reloads only the providers whose accounts changed and never reads credentials", async () => {
    const revisions: Record<string, string> = { big: "2:10", small: "1:7" };
    const names: Record<string, string> = { b1: "one", b2: "two", s1: "three" };
    const at = "2026-12-24T00:00:00.000Z";
    const loads: string[][] = [];
    const pool = Object.assign(async () => [], {
      unsafe: (query: string, params: unknown[] = []) => ({
        async values() {
          if (!query.includes('from "provider_accounts"')) return [];
          if (query.includes("group by")) return Object.entries(revisions);
          expect(query).not.toContain("credential_encrypted");
          const providers = params.filter((value): value is string => typeof value === "string");
          loads.push(providers);
          return [["b1", "big"], ["b2", "big"], ["s1", "small"]].filter(([, provider]) => providers.includes(provider!))
            .map(([id, provider]) => [id, provider, names[id!], "api_key", "", null, 100, true, null, 0, 0, null, at, at]);
        },
      }),
    }) as unknown as PostgresPool;
    const repo = createAccountRepository(createDrizzlePG(pool));
    const first = await repo.getRouteSnapshot();
    expect(first.accounts.map((account) => account.id)).toEqual(["b1", "b2", "s1"]);
    expect(first.accounts.every((account) => account.healthy)).toBe(true);

    repo.invalidateRouteSnapshot();
    const second = await repo.getRouteSnapshot();
    expect(second.accounts[0]).toBe(first.accounts[0]!);

    revisions.small = "1:8"; names.s1 = "renamed";
    repo.invalidateRouteSnapshot();
    const third = await repo.getRouteSnapshot();
    expect(third.accounts.map((account) => account.name)).toEqual(["one", "two", "renamed"]);

    delete revisions.big;
    repo.invalidateRouteSnapshot();
    expect((await repo.getRouteSnapshot()).accounts.map((account) => account.id)).toEqual(["s1"]);
    expect(loads).toEqual([["big", "small"], ["small"]]);
  });

  test("non-retryable failures do not invoke another candidate", async () => {
    let attempts = 0;
    await expect(recoverCall({
      maxAttempts: 3,
      signal: new AbortController().signal,
      attempt: async () => {
        attempts += 1;
        throw { kind: "invalid_request", retryable: false, safeMessage: "invalid", statusCode: 400, routeScope: null, retryAt: null };
      },
      mapError: (error) => error as never,
    })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(attempts).toBe(1);
  });
});
