import { afterEach, describe, expect, test } from "bun:test";

import type { PostgresPool } from "../../persistence/pool.js";
import { createRelayDeployService, parseCfAccounts, relayHandlerSource, type RelayJob } from "./relay-deploy.js";

const realFetch = globalThis.fetch;
/** Answers like a deployed relay: asks for the secret, then for a target. */
const relayAnswer = (init: RequestInit): Response => new Headers(init.headers).has("x-relay-secret")
  ? Response.json({ error: "Missing x-relay-target header" }, { status: 400 })
  : Response.json({ error: "Invalid relay secret" }, { status: 401 });
const handlerFor = (secret: string) => new Function(`return (${relayHandlerSource(secret)})`)() as (request: Request) => Promise<Response>;

function fakePool(inserted: unknown[][]): PostgresPool {
  return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("INSERT INTO proxies")) inserted.push(values);
    if (query.includes("settings_json")) return [{ settings_json: {} }];
    return [];
  }) as unknown as PostgresPool;
}

async function finished(service: ReturnType<typeof createRelayDeployService>, id: string): Promise<RelayJob> {
  for (let i = 0; i < 200; i += 1) {
    const job = service.status(id);
    if (job?.status === "completed") return job;
    await Bun.sleep(5);
  }
  throw new Error("job did not finish");
}

describe("relay handler", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("refuses requests without the secret", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("x");
    }) as unknown as typeof fetch;
    const response = await handlerFor("s3cret")(new Request("https://relay.test/", { headers: { "x-relay-target": "https://api.test" } }));
    expect(response.status).toBe(401);
    expect(called).toBe(false);
  });

  test("forwards to the target and strips routing and identifying headers", async () => {
    let seenUrl = "";
    let seen = new Headers();
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seenUrl = url;
      seen = new Headers(init.headers);
      return new Response("ok", { status: 201 });
    }) as unknown as typeof fetch;
    const response = await handlerFor("s")(new Request("https://relay.test/any", {
      method: "POST",
      body: "{}",
      headers: { "x-relay-secret": "s", "x-relay-target": "https://api.test", "x-relay-path": "/v1/chat?x=1", "x-upstream-path": "/v1/chat?x=1", authorization: "Bearer k", "x-forwarded-for": "1.2.3.4" },
    }));
    expect(response.status).toBe(201);
    expect(seenUrl).toBe("https://api.test/v1/chat?x=1");
    expect(seen.get("authorization")).toBe("Bearer k");
    for (const name of ["x-relay-secret", "x-relay-target", "x-relay-path", "x-upstream-path", "x-forwarded-for"]) expect(seen.has(name)).toBe(false);
  });

  test("rejects non-HTTPS targets and path tricks", async () => {
    const handler = handlerFor("s");
    const ask = (target: string, path = "/") => handler(new Request("https://relay.test/", { headers: { "x-relay-secret": "s", "x-relay-target": target, "x-relay-path": path } }));
    expect((await ask("http://169.254.169.254")).status).toBe(400);
    expect((await ask("https://user:pw@api.test")).status).toBe(400);
    expect((await ask("https://api.test", "evil.test")).status).toBe(400);
    expect((await handler(new Request("https://relay.test/", { headers: { "x-relay-secret": "s" } }))).status).toBe(400);
  });
});

describe("parseCfAccounts", () => {
  test("parses optional domains and never echoes tokens in errors", () => {
    const { accounts, errors } = parseCfAccounts("a@b.c|acct|tok\n\nteam|acct2|tok2|example.com\nbad|TOPSECRET");
    expect(accounts).toEqual([{ label: "a@b.c", accountId: "acct", token: "tok", domain: null }, { label: "team", accountId: "acct2", token: "tok2", domain: "example.com" }]);
    expect(errors).toEqual(["line 4: expected name|accountID|apiToken[|domain]"]);
  });
});

describe("relay deployment", () => {
  test("deploys to Vercel, verifies the relay, and saves it as a relay proxy", async () => {
    const inserted: unknown[][] = [];
    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url.endsWith("/v13/deployments")) return Response.json({ id: "dpl" });
      if (url.includes("/v9/projects/")) return Response.json({});
      if (url.includes("/v13/deployments/dpl")) return Response.json({ readyState: "READY", alias: ["relay.vercel.app"] });
      if (url === "https://relay.vercel.app") return relayAnswer(init);
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    let mutated = 0;
    const service = createRelayDeployService(fakePool(inserted), () => { mutated += 1; }, fake, 1);
    const started = await service.startVercel({ token: "VERCELTOKEN", count: 1 });
    const job = await finished(service, (started.data as { jobId: string }).jobId);
    expect(job.results[0]).toMatchObject({ state: "done", url: "https://relay.vercel.app" });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toContain("relay.vercel.app");
    expect(mutated).toBe(1);
    expect(calls.some((call) => call.startsWith("PATCH") && call.includes("/v9/projects/"))).toBe(true);
  });

  test("an unverified relay is reported as failed and not saved", async () => {
    const inserted: unknown[][] = [];
    const fake = (async (url: string) => {
      if (url.endsWith("/v13/deployments")) return Response.json({ id: "dpl" });
      if (url.includes("/v9/projects/")) return Response.json({});
      if (url.includes("/v13/deployments/dpl")) return Response.json({ readyState: "READY", url: "open.vercel.app" });
      return new Response("open", { status: 200 });
    }) as unknown as typeof fetch;
    const service = createRelayDeployService(fakePool(inserted), () => {}, fake, 1);
    const started = await service.startVercel({ token: "T" });
    const job = await finished(service, (started.data as { jobId: string }).jobId);
    expect(job.results[0]?.state).toBe("failed");
    expect(inserted).toHaveLength(0);
  });

  test("Cloudflare: zones use the account filter, domains use PUT, and failures hide tokens", async () => {
    const inserted: unknown[][] = [];
    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      calls.push(`${init.method ?? "GET"} ${url.replace("https://api.cloudflare.com/client/v4", "")}`);
      if (auth === "Bearer BADTOKEN") return Response.json({ success: false, errors: [{ code: 1, message: "failed for BADTOKEN" }] });
      if (url.includes("/zones?")) return Response.json({ success: true, result: [{ id: "z1", name: "example.com" }] });
      if (url.includes("/workers/")) return Response.json({ success: true, result: {} });
      return relayAnswer(init);
    }) as unknown as typeof fetch;
    const service = createRelayDeployService(fakePool(inserted), () => {}, fake, 1);
    const started = await service.startCloudflare({ accounts: "good|acct|GOODTOKEN\nbad|acct2|BADTOKEN", prefix: "cf" });
    const job = await finished(service, (started.data as { jobId: string }).jobId);
    expect(job.results[0]?.state).toBe("done");
    expect(job.results[0]?.url).toContain(".example.com");
    expect(job.results[1]?.state).toBe("failed");
    expect(job.results[1]?.error).not.toContain("BADTOKEN");
    expect(calls.some((call) => call.startsWith("GET /zones?") && call.includes("account.id=acct"))).toBe(true);
    expect(calls.some((call) => call.startsWith("PUT /accounts/acct/workers/domains"))).toBe(true);
    expect(JSON.stringify(job)).not.toContain("GOODTOKEN");
    expect(inserted).toHaveLength(1);
  });

  test("falls back to a Global API Key for email accounts", async () => {
    const seen: string[] = [];
    const fake = (async (_url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (headers.has("x-auth-key")) {
        seen.push("global");
        return Response.json({ success: true, result: [{ id: "z", name: "x.com" }] });
      }
      seen.push("bearer");
      return Response.json({ success: false, errors: [{ code: 6003, message: "bad" }] });
    }) as unknown as typeof fetch;
    const service = createRelayDeployService(fakePool([]), () => {}, fake, 1);
    const result = await service.testCloudflare({ accounts: "me@x.com|acct|KEY" });
    expect(seen.slice(0, 2)).toEqual(["bearer", "global"]);
    expect((result.data as { results: Array<{ ready: boolean }> }).results[0]?.ready).toBe(true);
  });

  test("validates input", async () => {
    const service = createRelayDeployService(fakePool([]), () => {}, realFetch, 1);
    expect((await service.startVercel({})).status).toBe(400);
    expect((await service.startVercel({ token: "t", count: 101 })).status).toBe(400);
    expect((await service.startCloudflare({ accounts: "" })).status).toBe(400);
    expect((await service.startCloudflare({ accounts: "salah format" })).status).toBe(400);
  });
});
