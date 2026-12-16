import { describe, expect, test } from "bun:test";

import type { PostgresPool } from "../../persistence/pool.js";
import { createRelayDeployService, relayHandlerSource, type RelayJob } from "./relay-deploy.js";
import { RELAY_PROJECT, VercelError, classifyRelay, cleanVercelToken, limitAction, resolveVercelTeam } from "./vercel-relay.js";

const asFetch = (handler: (url: string, init: RequestInit) => Response | Promise<Response>): typeof fetch => (async (url: string, init: RequestInit = {}) => handler(url, init)) as unknown as typeof fetch;
const invalid = (): Response => Response.json({ error: { code: "forbidden", message: "Not authorized", invalidToken: true } }, { status: 403 });

/** Pool with one settings row and a list of proxies. */
function fakePool(hosts: Map<string, { name: string; open: boolean }>): PostgresPool {
  let settings: unknown = {};
  return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT settings_json")) return [{ settings_json: settings }];
    if (query.includes("UPDATE settings")) settings = values[0];
    if (query.includes("SELECT host FROM proxies")) return [...hosts.keys()].map((host) => ({ host }));
    if (query.includes("UPDATE proxies")) {
      const row = hosts.get(values[1] as string);
      if (row === undefined) return [];
      row.open = values[0] as boolean;
      return [{ id: "x" }];
    }
    if (query.includes("INSERT INTO proxies")) hosts.set(values[3] as string, { name: values[1] as string, open: values[2] as boolean });
    return [];
  }) as unknown as PostgresPool;
}

async function finished(service: ReturnType<typeof createRelayDeployService>, started: { data?: unknown }): Promise<RelayJob> {
  for (let i = 0; i < 600; i += 1) {
    const job = service.status((started.data as { jobId: string }).jobId);
    if (job?.status === "completed") return job;
    await Bun.sleep(5);
  }
  throw new Error("job did not finish");
}

/** Fake Vercel account whose token only works with its team. Deployed code really runs. */
function account(options: { readonly deployError?: (count: number) => Response | null; readonly protect?: boolean } = {}) {
  const relays = new Map<string, (request: Request) => Promise<Response>>();
  const projects: Array<Record<string, unknown>> = [];
  let deploys = 0;
  const leaked: string[] = [];
  const fetcher = asFetch(async (raw, init) => {
    const url = new URL(raw);
    const headers = new Headers(init.headers);
    if (url.hostname !== "api.vercel.com") {
      if (headers.has("authorization")) leaked.push(raw);
      const relay = relays.get(url.hostname);
      return relay === undefined ? new Response("DEPLOYMENT_NOT_FOUND", { status: 404 }) : relay(new Request(raw, { headers }));
    }
    if (headers.get("authorization") !== "Bearer GOOD") return invalid();
    if (url.pathname === "/v2/user") return Response.json({ user: { defaultTeamId: "team_1" } });
    if (url.pathname === "/v2/teams") return Response.json({ teams: [{ id: "team_0", slug: "other", name: "Other" }, { id: "team_1", slug: "mine", name: "Mine" }] });
    if (url.searchParams.get("teamId") !== "team_1") return Response.json({ error: { code: "forbidden", message: "Not authorized" } }, { status: 403 });
    if (url.pathname === "/v13/deployments") {
      deploys += 1;
      const error = options.deployError?.(deploys) ?? null;
      if (error !== null) return error;
      const body = JSON.parse(String(init.body)) as { name: string; files: Array<{ file: string; data: string }> };
      const source = (body.files[0]?.data ?? "").replace("export const config", "const config").replace("export default handler;", "return handler;");
      relays.set(`${body.name}.vercel.app`, options.protect === true ? async () => new Response("<title>Authentication Required</title>", { status: 401 }) : new Function(source)());
      return Response.json({ id: body.name });
    }
    if (url.pathname.startsWith("/v13/deployments/")) return Response.json({ readyState: "READY", alias: [`${url.pathname.split("/").pop()}-mine.vercel.app`, `${url.pathname.split("/").pop()}.vercel.app`] });
    if (init.method === "PATCH") return Response.json({ error: { message: "plan does not allow this" } }, { status: 402 });
    if (url.pathname === "/v9/projects") {
      const page = Number(url.searchParams.get("until") ?? 0);
      return Response.json({ projects: projects.slice(page, page + 2), pagination: { next: page + 2 < projects.length ? page + 2 : null } });
    }
    return new Response("{}", { status: 404 });
  });
  return { relays, projects, fetcher, leaked, deploys: () => deploys };
}

describe("Vercel token", () => {
  test("is cleaned, and wrong kinds are named without repeating them", () => {
    for (const value of ["abc", " abc\n", "Bearer abc", 'VERCEL_TOKEN="abc"', "'abc'"]) expect(cleanVercelToken(value)).toEqual({ token: "abc" });
    for (const value of ["", undefined, "a b", "vck_123"]) expect(cleanVercelToken(value)).toHaveProperty("error");
    expect(JSON.stringify(cleanVercelToken("vck_SECRET"))).not.toContain("SECRET");
  });

  test("a rejected token stops before any job starts", async () => {
    const { fetcher, deploys } = account();
    const service = createRelayDeployService(fakePool(new Map()), () => {}, fetcher, 1);
    for (const result of [await service.startVercel({ token: "BAD" }), await service.importVercel({ token: "BAD" })]) {
      expect(result.status).toBe(400);
      expect(result.message).toContain("rejected this token");
    }
    expect(deploys()).toBe(0);
  });

  test("the team is found automatically, or by ID, slug or name", async () => {
    const { fetcher } = account();
    expect(await resolveVercelTeam(fetcher, "GOOD", "")).toEqual({ id: "team_1", name: "Mine" });
    expect((await resolveVercelTeam(fetcher, "GOOD", "other")).id).toBe("team_0");
    expect((await resolveVercelTeam(fetcher, "GOOD", "team_9")).id).toBe("team_9");
    await expect(resolveVercelTeam(fetcher, "GOOD", "nope")).rejects.toThrow("cannot see a team");
    const limited = asFetch((url) => (url.includes("/v2/user") ? Response.json({ error: { message: "no" } }, { status: 403 }) : Response.json({ teams: [{ id: "team_5", slug: "s" }] })));
    expect((await resolveVercelTeam(limited, "T", "")).id).toBe("team_5");
  });
});

describe("Vercel relay jobs", () => {
  test("a team token deploys without a typed team, and the deployed code is verified", async () => {
    const hosts = new Map<string, { name: string; open: boolean }>();
    const { fetcher, leaked } = account();
    const service = createRelayDeployService(fakePool(hosts), () => {}, fetcher, 1);
    const job = await finished(service, await service.startVercel({ token: "GOOD", count: 4, prefix: "toko" }));
    expect(job.team).toBe("Mine");
    expect(job.results.map((row) => row.state)).toEqual(["done", "done", "done", "done"]);
    expect(hosts.size).toBe(4);
    for (const name of job.results.map((row) => row.name)) {
      expect(RELAY_PROJECT.test(name)).toBe(true);
      expect(hosts.has(`${name}.vercel.app`)).toBe(true);
    }
    expect(leaked).toEqual([]);
  });

  test("a relay behind Vercel's login is not taken for a working one", async () => {
    const hosts = new Map<string, { name: string; open: boolean }>();
    const service = createRelayDeployService(fakePool(hosts), () => {}, account({ protect: true }).fetcher, 1);
    const job = await finished(service, await service.startVercel({ token: "GOOD" }));
    expect(job.results[0]?.state).toBe("failed");
    expect(job.results[0]?.error).toContain("Deployment Protection");
    expect(hosts.size).toBe(0);
  });

  test("short limits pause and continue, long ones stop the job", async () => {
    const limited = (message: string): Response => Response.json({ error: { code: "rate_limited", message } }, { status: 429 });
    const short = account({ deployError: (count) => (count === 1 ? limited("Too many requests - try again in 1 second") : null) });
    const paused = createRelayDeployService(fakePool(new Map()), () => {}, short.fetcher, 1);
    const resumed = await finished(paused, await paused.startVercel({ token: "GOOD", count: 2 }));
    expect(resumed.results.map((row) => row.state)).toEqual(["done", "done"]);

    const long = createRelayDeployService(fakePool(new Map()), () => {}, account({ deployError: () => limited("try again in 24 hours") }).fetcher, 1);
    const stopped = await finished(long, await long.startVercel({ token: "GOOD", count: 10 }));
    expect(stopped.stopped).toBe("daily_limit");
    expect(stopped.results.filter((row) => row.state === "skipped").length).toBeGreaterThanOrEqual(7);
  });

  test("limit rules", () => {
    const error = (message: string, status = 429, reset: number | null = null): VercelError => new VercelError(message, status, false, reset);
    expect(limitAction(error("You have reached the maximum project limit", 402))).toEqual({ kind: "stop", reason: "project_limit" });
    expect(limitAction(error("try again in 15 minutes"))).toEqual({ kind: "pause", ms: 900_000 });
    expect(limitAction(error("try again in 16 minutes"))).toEqual({ kind: "stop", reason: "daily_limit" });
    expect(limitAction(error("slow down"))).toEqual({ kind: "pause", ms: 300_000 });
    expect(limitAction(error("slow down", 429, 61_000), 1000)).toEqual({ kind: "pause", ms: 60_000 });
    expect(limitAction(error("bad file", 400))).toBeNull();
    expect(limitAction(new Error("x"))).toBeNull();
  });

  test("import adds working relays, lists broken ones, and refilling repairs them", async () => {
    const hosts = new Map<string, { name: string; open: boolean }>();
    const vercel = account();
    const service = createRelayDeployService(fakePool(hosts), () => {}, vercel.fetcher, 1);
    await finished(service, await service.startVercel({ token: "GOOD" }));
    const [mine] = [...hosts.keys()];
    const live = (name: string, host = `${name}.vercel.app`) => ({ name, targets: { production: { alias: [host] } } });
    const handler = (secret: string) => new Function(`return (${relayHandlerSource(secret)})`)() as (request: Request) => Promise<Response>;
    vercel.relays.set("vercel-relay-abc12-1.vercel.app", async () => Response.json({ error: "Missing x-relay-target header" }, { status: 400 }));
    vercel.relays.set("vercel-relay-abc12-2.vercel.app", handler("another-router"));
    vercel.relays.set("blog.vercel.app", async () => new Response("my blog"));
    vercel.projects.push(live("mine", mine as string), live("vercel-relay-abc12-1"), live("vercel-relay-abc12-2"), { name: "vercel-relay-abc12-3", latestDeployments: [] }, live("blog"), { name: "shop", latestDeployments: [] });

    const result = await service.importVercel({ token: "GOOD" });
    expect(result.data).toEqual({ team: "Mine", projects: 6, added: 1, existing: 1, open: 1, repair: ["vercel-relay-abc12-2", "vercel-relay-abc12-3"], complete: true });
    expect(hosts.get("vercel-relay-abc12-1.vercel.app")).toEqual({ name: "vercel-relay-abc12-1", open: true });
    expect(vercel.leaked).toEqual([]);

    const job = await finished(service, await service.startVercel({ token: "GOOD", projectNames: ["vercel-relay-abc12-2", "vercel-relay-abc12-3"] }));
    expect(job.results.every((row) => row.state === "done")).toBe(true);
    expect(hosts.size).toBe(4);
    const again = await service.importVercel({ token: "GOOD" });
    expect((again.data as { repair: string[] }).repair).not.toContain("vercel-relay-abc12-2");
  });

  test("other sites in the account can never be deployed over", async () => {
    const { fetcher, deploys } = account();
    const service = createRelayDeployService(fakePool(new Map()), () => {}, fetcher, 1);
    for (const projectNames of [["blog"], ["my-relay"], [], "vercel-relay-abc12-1", ["vercel-relay-abc12-1", "shop"]]) expect((await service.startVercel({ token: "GOOD", projectNames })).status).toBe(400);
    expect(deploys()).toBe(0);
  });

  test("the secret is only sent to an address that asks for it", async () => {
    const sent: string[] = [];
    const spy = asFetch((_url, init) => {
      const secret = new Headers(init.headers).get("x-relay-secret");
      if (secret !== null) sent.push(secret);
      return new Response("login", { status: 401 });
    });
    expect(await classifyRelay(spy, "https://a.vercel.app", "s3cret")).toBe("protected");
    expect(sent).toEqual([]);
  });
});
