/** Key status as the portal shows it. */
export type KeyState = "active" | "paused" | "suspended" | "expired";

/** `GET /account/api/me`. */
export interface AccountOverview {
  readonly key: { readonly id: string; readonly prefix: string; readonly name: string; readonly plan: string | null; readonly trial: boolean; readonly managed: boolean; readonly createdAt: string; readonly lastUsedAt: string | null };
  readonly status: { readonly state: KeyState; readonly suspendReason: string | null; readonly suspendDetail: string | null; readonly selfUnbanLeft: number };
  readonly period: { readonly expiresAt: string; readonly expired: boolean } | null;
  readonly limits: { readonly rpm: number | null; readonly concurrent: number | null; readonly maxIps: number | null; readonly maxInputTokens: number | null };
  readonly quota: { readonly kind: "unlimited" | "token"; readonly total: number | null; readonly used: number; readonly left: number | null; readonly dailyBudget: number | null; readonly usedToday: number; readonly requestsToday: number };
  readonly alerts: ReadonlyArray<{ readonly level: "info" | "warn" | "danger"; readonly code: string }>;
  readonly links: { readonly baseUrl: string; readonly botUrl: string | null };
}

/** `GET /account/api/usage`. */
export interface AccountUsage {
  readonly days: number;
  readonly series: ReadonlyArray<{ readonly day: string; readonly requests: number; readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens: number; readonly weightedTokens: number; readonly rejected: number }>;
  readonly models: ReadonlyArray<{ readonly model: string; readonly requests: number; readonly tokens: number; readonly errors: number }>;
}

/** One request row. */
export interface AccountRequest {
  readonly id: number;
  readonly at: string;
  readonly endpoint: string;
  readonly model: string;
  readonly status: number;
  readonly error: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly durationMs: number | null;
  readonly ttftMs: number | null;
  readonly ip: string | null;
  readonly client: string | null;
}

/** `GET /account/api/models`. */
export interface AccountModels {
  readonly brand: string | null;
  readonly models: ReadonlyArray<{ readonly id: string; readonly state: "ok" | "degraded" | "idle"; readonly requests: number }>;
}

/** `GET /account/api/orders`. */
export interface AccountOrders {
  readonly rows: ReadonlyArray<{ readonly id: string; readonly plan: string; readonly days: number; readonly amountIdr: number; readonly discountIdr: number; readonly status: string; readonly renewal: boolean; readonly createdAt: string | null; readonly paidAt: string | null }>;
}

/** `GET /account/api/ips`. */
export interface AccountIps {
  readonly maxIps: number | null;
  /** IPs holding a slot now (seen in the last hour). */
  readonly active: ReadonlyArray<{ readonly ip: string; readonly lastSeen: string }>;
  readonly unbindsLeft: number;
  readonly unbindDaily: number;
  readonly sampled: number;
  readonly rows: ReadonlyArray<{ readonly ip: string; readonly requests: number; readonly lastSeen: string; readonly clients: readonly string[] }>;
}

/** A failed portal call. `status` 401 means the session ended. */
export class AccountApiError extends Error {
  /**
   * @param status HTTP status.
   * @param code Error code from the server.
   * @param message Message from the server.
   */
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init?: { readonly method?: "GET" | "POST"; readonly body?: unknown }): Promise<T> {
  const method = init?.method ?? "GET";
  const response = await fetch(`/account/api${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "POST" ? { "content-type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify(init?.body ?? {}) : undefined,
  });
  const data = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) throw new AccountApiError(response.status, data?.error?.code ?? "error", data?.error?.message ?? `HTTP ${response.status}`);
  return data as T;
}

/** Typed calls to the customer portal API. */
export const accountApi = {
  login: (key: string) => call<{ ok: true }>("/login", { method: "POST", body: { key } }),
  logout: () => call<{ ok: true }>("/logout", { method: "POST" }),
  me: () => call<AccountOverview>("/me"),
  usage: (days: number) => call<AccountUsage>(`/usage?days=${days}`),
  requests: (cursor: number | null, errorsOnly: boolean) =>
    call<{ rows: AccountRequest[]; nextCursor: number | null }>(`/requests?${new URLSearchParams({ ...(cursor === null ? {} : { cursor: String(cursor) }), ...(errorsOnly ? { errors: "1" } : {}) }).toString()}`),
  models: () => call<AccountModels>("/models"),
  orders: () => call<AccountOrders>("/orders"),
  ips: () => call<AccountIps>("/ips"),
  reveal: () => call<{ ok: true; key: string }>("/key/reveal", { method: "POST" }),
  rotate: () => call<{ ok: true; key: string }>("/key/rotate", { method: "POST" }),
  pause: () => call<{ ok: true }>("/key/pause", { method: "POST" }),
  resume: () => call<{ ok: true }>("/key/resume", { method: "POST" }),
  rename: (name: string) => call<{ ok: true }>("/key/rename", { method: "POST", body: { name } }),
  unban: () => call<{ ok: true; left: number }>("/key/unban", { method: "POST" }),
  unbindIp: (ip: string | null) => call<{ ok: true; removed: number; left: number }>("/key/unbind-ip", { method: "POST", body: { ip } }),
  test: (model: string | null) => call<{ ok: true; model: string; reply: string; ms: number }>("/key/test", { method: "POST", body: { model } }),
};
