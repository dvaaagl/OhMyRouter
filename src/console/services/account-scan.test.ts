import { expect, test } from "bun:test";
import { egressFetch } from "../../proxy/transport/egress.js";
import { createAccountScanService, scanVerdict } from "./account-scan.js";

test("only a refused credential counts as dead", () => {
  expect(scanVerdict(null, 401).verdict).toBe("dead");
  expect(scanVerdict(null, 403).verdict).toBe("dead");
  expect(scanVerdict(null, 429).verdict).toBe("limited");
  expect(scanVerdict(null, 500).verdict).toBe("failed");
  expect(scanVerdict(null, null).verdict).toBe("failed");
  expect(scanVerdict(3, 200).verdict).toBe("ok");
  // A built-in list answers without any request, which proves nothing about the key.
  expect(scanVerdict(3, null).verdict).toBe("unsupported");
});

test("scans accounts and never reports the credential", async () => {
  const server = Bun.serve({ port: 0, fetch: (request) => new Response(null, { status: request.headers.get("authorization") === "good-key" ? 200 : 401 }) });
  try {
    const accounts = ["good", "bad"].map((id) => ({ id, name: id, provider: "p", active: true }));
    const pool = (async (strings: TemplateStringsArray) => (strings.join("").includes("FROM provider_accounts WHERE credential_kind") ? accounts : [])) as never;
    const registry = {
      get: () => ({
        url: server.url,
        // Real adapters read their own fields, so the scanner must call this as a method.
        async discoverModels({ credential }: { credential: string }) {
          const response = await egressFetch(this.url, { headers: { authorization: credential } });
          if (!response.ok) throw new Error(`refused ${credential}`);
          return [{}];
        },
      }),
    } as never;
    const scans = createAccountScanService(pool, registry, async (id) => `${id}-key`);
    const started = await scans.start({});
    const id = (started.data as { id: string }).id;
    for (let i = 0; i < 100 && scans.status(id)?.status === "running"; i++) await Bun.sleep(20);
    const job = scans.status(id);
    expect(job?.status).toBe("done");
    expect(Object.fromEntries((job?.items ?? []).map((item) => [item.id, item.verdict]))).toEqual({ good: "ok", bad: "dead" });
    expect(JSON.stringify(job)).not.toContain("-key");
  } finally {
    server.stop(true);
  }
});

test("a scan can target one provider, and the provider list carries account counts", async () => {
  const seen: unknown[][] = [];
  const pool = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    seen.push(values);
    if (sql.includes("GROUP BY provider")) return [{ provider: "subq", accounts: "1000", active: "998" }, { provider: "mordiem", accounts: 4, active: 0 }];
    return [];
  }) as never;
  const scans = createAccountScanService(pool, { get: () => undefined } as never, async () => null);
  expect(await scans.providers()).toEqual([{ provider: "subq", accounts: 1000, active: 998 }, { provider: "mordiem", accounts: 4, active: 0 }]);
  const started = await scans.start({ provider: " mordiem " });
  expect(started.ok).toBe(true);
  expect(seen.at(-1)).toContain("mordiem");
});
