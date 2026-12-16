const VERCEL_API = "https://api.vercel.com";
const MAX_PAGES = 60;
const IMPORT_LIMIT_MS = 85_000;
const PROBE_WORKERS = 10;
const DEFAULT_PAUSE_MS = 5 * 60_000;
/** Longest rate limit worth waiting for; a longer one ends the job. */
const MAX_PAUSE_MS = 15 * 60_000;

/** Only projects named like a relay may be deployed over, so other sites in the account stay safe. */
export const RELAY_PROJECT = /^[a-z0-9._-]*relay[a-z0-9._-]*-[a-z0-9]{3,7}-\d{1,3}$/;

type Fetch = typeof fetch;
type Json = Record<string, any>; // Vercel JSON; callers read known fields.

/** A refused Vercel API call. */
export class VercelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly invalidToken: boolean,
    readonly resetAt: number | null,
  ) {
    super(message);
  }
}

/**
 * Cleans a pasted token.
 *
 * @param value Form value.
 * @returns The token, or an explanation for the admin. It never repeats the token.
 */
export function cleanVercelToken(value: unknown): { readonly token: string } | { readonly error: string } {
  const token = (typeof value === "string" ? value : "").trim().replace(/^(?:export\s+)?VERCEL_TOKEN\s*=\s*/i, "").replace(/^Bearer\s+/i, "").replace(/^["']|["']$/g, "").trim();
  if (token === "") return { error: "Vercel token is required" };
  if (!/^[\x21-\x7e]+$/.test(token)) return { error: "The token contains spaces or unusual characters. Copy it again from vercel.com/account/tokens" };
  if (token.startsWith("vck_")) return { error: "This is an AI Gateway key, not an account token. Create one at vercel.com/account/tokens" };
  return { token };
}

/**
 * Calls the Vercel API.
 *
 * @param fetchImpl Fetch implementation.
 * @param token Account token.
 * @param path API path, starting with a slash.
 * @param init Method, body and signal.
 * @returns Parsed JSON.
 * @throws {VercelError} When Vercel refuses the call.
 */
export async function vercelCall(fetchImpl: Fetch, token: string, path: string, init: RequestInit = {}): Promise<Json> {
  const response = await fetchImpl(`${VERCEL_API}${path}`, { signal: AbortSignal.timeout(30_000), ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const body = (await response.json().catch(() => ({}))) as Json;
  if (response.ok) return body;
  const error = (body.error ?? {}) as Json;
  const invalid = error.invalidToken === true || response.status === 401;
  const reset = Number(error.limit?.resetMs ?? Number(error.limit?.reset) * 1000);
  const message = invalid
    ? "Vercel rejected this token. It is wrong, expired or deleted. Create a new one at vercel.com/account/tokens"
    : response.status === 403
      ? `Vercel 403: ${String(error.message ?? "not authorized")}. The token may lack access to this team. Create it with the right scope, or fill in the team`
      : `Vercel ${response.status}: ${String(error.message ?? "request failed")}`;
  throw new VercelError(message, response.status, invalid, Number.isFinite(reset) && reset > 0 ? reset : null);
}

/** The Vercel team a run works in. */
export interface VercelTeam {
  readonly id: string | null;
  readonly name: string | null;
}

/**
 * Checks the token and finds its team. A token limited to one team needs that team on every
 * call, so it is looked up when the admin leaves it empty.
 *
 * @param fetchImpl Fetch implementation.
 * @param token Account token.
 * @param wanted Team ID, slug or name typed by the admin; empty to detect it.
 * @returns The team to use.
 * @throws {VercelError} When the token is invalid or the team does not exist.
 */
export async function resolveVercelTeam(fetchImpl: Fetch, token: string, wanted: string): Promise<VercelTeam> {
  // A limited token may not read one of these; only a rejected token or a rate limit stops here.
  const optional = async (path: string): Promise<Json> => vercelCall(fetchImpl, token, path).catch((error: unknown) => {
    if (error instanceof VercelError && !error.invalidToken && error.status !== 429) return {};
    throw error;
  });
  const [user, list] = await Promise.all([optional("/v2/user"), optional("/v2/teams?limit=100")]);
  const teams = (Array.isArray(list.teams) ? list.teams : []) as Array<{ id: string; slug?: string; name?: string }>;
  const pick = (team: (typeof teams)[number]): VercelTeam => ({ id: team.id, name: team.name ?? team.slug ?? team.id });
  if (wanted !== "") {
    const found = teams.find((team) => [team.id, team.slug, team.name].some((value) => value?.toLowerCase() === wanted.toLowerCase()));
    if (found !== undefined) return pick(found);
    if (wanted.startsWith("team_")) return { id: wanted, name: wanted };
    throw new VercelError(`This token cannot see a team called "${wanted.slice(0, 60)}". Leave the field empty to detect it`, 404, false, null);
  }
  const preferred = typeof user.user?.defaultTeamId === "string" ? (user.user.defaultTeamId as string) : null;
  const team = teams.find((row) => row.id === preferred) ?? teams[0];
  return team === undefined ? { id: preferred, name: preferred } : pick(team);
}

/** Adds the team to an API path. */
export const withTeam = (path: string, teamId: string | null): string => (teamId === null ? path : `${path}${path.includes("?") ? "&" : "?"}teamId=${encodeURIComponent(teamId)}`);

/** What a Vercel refusal means for the rest of a job. */
export type LimitAction = { readonly kind: "stop"; readonly reason: "project_limit" | "daily_limit" | "invalid_token" } | { readonly kind: "pause"; readonly ms: number } | null;

const UNIT_MS: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 };

/**
 * Decides whether a job should pause or stop after an error.
 *
 * @param error Error from a deployment.
 * @param now Current time in milliseconds.
 * @returns The action, or null when only this relay failed.
 */
export function limitAction(error: unknown, now = Date.now()): LimitAction {
  if (!(error instanceof VercelError)) return null;
  if (error.invalidToken) return { kind: "stop", reason: "invalid_token" };
  if (/reached the .*project.*limit/i.test(error.message)) return { kind: "stop", reason: "project_limit" };
  const text = /try again in (\d+)\s*(second|minute|hour|day)/i.exec(error.message);
  if (error.status !== 429 && text === null) return null;
  const ms = text !== null ? Number(text[1]) * (UNIT_MS[(text[2] as string).toLowerCase()] as number) : error.resetAt !== null ? Math.max(1000, error.resetAt - now) : DEFAULT_PAUSE_MS;
  return ms > MAX_PAUSE_MS ? { kind: "stop", reason: "daily_limit" } : { kind: "pause", ms };
}

/** What answers at a project's address. */
export type RelayKind = "secured" | "wrong_secret" | "open" | "empty" | "protected" | "other";

/**
 * Finds out whether an address is a relay. The Vercel token is never sent to it, and the relay
 * secret only after the address has identified itself as a secured relay.
 *
 * @param fetchImpl Fetch implementation.
 * @param url Relay address.
 * @param secret Shared relay secret, if one exists.
 * @param signal Optional overall deadline.
 * @returns What was found.
 */
export async function classifyRelay(fetchImpl: Fetch, url: string, secret: string | null, signal?: AbortSignal): Promise<RelayKind> {
  const ask = async (headers: Record<string, string>): Promise<{ status: number; text: string }> => {
    const timeout = AbortSignal.timeout(10_000);
    const response = await fetchImpl(url, { headers, redirect: "manual", signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]) });
    return { status: response.status, text: (await response.text()).slice(0, 20_000) };
  };
  try {
    const first = await ask({});
    if (first.status === 400 && first.text.includes("Missing x-relay-target header")) return "open";
    if (first.status === 404 && first.text.includes("DEPLOYMENT_NOT_FOUND")) return "empty";
    if (first.status === 401 && first.text.includes("Invalid relay secret")) {
      if (secret === null) return "wrong_secret";
      const second = await ask({ "x-relay-secret": secret });
      return second.status === 400 && second.text.includes("Missing x-relay-target header") ? "secured" : "wrong_secret";
    }
    // Vercel's own login page also answers 401, or redirects to the login.
    return first.status === 401 || first.status === 403 || (first.status >= 300 && first.status < 400) ? "protected" : "other";
  } catch {
    return "other";
  }
}

/** One project of the account that concerns the proxy pool. */
export interface FoundRelay {
  readonly name: string;
  readonly host: string | null;
  readonly kind: RelayKind;
}

/** Picks the stable address of a project, or null when nothing is deployed. */
function projectHost(project: Json): string | null {
  const deployments = (Array.isArray(project.latestDeployments) ? project.latestDeployments : []) as Json[];
  const ready = deployments.find((row) => row.readyState === "READY");
  const names = [project.targets?.production?.alias, ready?.alias].flatMap((value) => (Array.isArray(value) ? value : [])).filter((value): value is string => typeof value === "string" && /^[a-z0-9.-]+$/i.test(value));
  const own = names.filter((name) => name.endsWith(".vercel.app")).sort((left, right) => left.length - right.length)[0];
  return own ?? names[0] ?? (typeof ready?.url === "string" ? ready.url : null);
}

/**
 * Looks through every project of the account for relays. Changes nothing on Vercel.
 *
 * @param fetchImpl Fetch implementation.
 * @param token Account token.
 * @param teamId Team to read, if any.
 * @param secret Shared relay secret, if one exists.
 * @returns Project count, relays, and whether every project was checked in time.
 */
export async function findRelays(fetchImpl: Fetch, token: string, teamId: string | null, secret: string | null): Promise<{ readonly projects: number; readonly found: FoundRelay[]; readonly complete: boolean }> {
  const deadline = AbortSignal.timeout(IMPORT_LIMIT_MS);
  const projects: Json[] = [];
  let until: string | null = null;
  let complete = false;
  for (let page = 0; page < MAX_PAGES && !deadline.aborted; page += 1) {
    const body: Json = await vercelCall(fetchImpl, token, withTeam(`/v9/projects?limit=20${until === null ? "" : `&until=${encodeURIComponent(until)}`}`, teamId));
    const rows: Json[] = Array.isArray(body) ? body : Array.isArray(body.projects) ? body.projects : [];
    projects.push(...rows);
    const next: unknown = body.pagination?.next;
    if (rows.length === 0 || next === null || next === undefined) {
      complete = true;
      break;
    }
    until = String(next);
  }
  const found: FoundRelay[] = [];
  let index = 0;
  await Promise.all(Array.from({ length: PROBE_WORKERS }, async () => {
    for (;;) {
      const project = projects[index];
      index += 1;
      if (project === undefined) return;
      const host = projectHost(project);
      const kind = host === null ? "empty" : await classifyRelay(fetchImpl, `https://${host}`, secret, deadline);
      if (deadline.aborted) {
        complete = false;
        return;
      }
      if (kind !== "other") found.push({ name: String(project.name ?? ""), host, kind });
    }
  }));
  return { projects: projects.length, found, complete };
}
