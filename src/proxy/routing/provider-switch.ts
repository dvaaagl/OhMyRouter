/**
 * Provider on/off switch.
 *
 * A provider that is switched off gets no new requests: it is dropped from the route plan
 * and hidden from the model lists. Requests already sent upstream are left alone, because
 * the switch is only read when a request's route plan is built.
 */

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

const SETTING_KEY = "provider_switch";
const MAX_PROVIDERS = 1000;
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Stored switch state: the providers that are off. */
export interface ProviderSwitchState {
  readonly disabled: readonly string[];
}

let disabled: ReadonlySet<string> = new Set();

/**
 * Whether a provider is switched off.
 *
 * @param providerId Built-in provider id or custom provider slug.
 * @returns True while the provider takes no new requests.
 */
export function isProviderOff(providerId: string): boolean {
  return disabled.has(providerId);
}

/**
 * Providers that are switched off, sorted.
 *
 * @returns Provider ids.
 */
export function disabledProviders(): readonly string[] {
  return [...disabled].sort();
}

/**
 * Parses stored or submitted state, dropping anything malformed.
 *
 * @param value Raw JSON value.
 * @returns Clean state.
 */
export function parseProviderSwitch(value: unknown): ProviderSwitchState {
  const list = typeof value === "object" && value !== null ? (value as { disabled?: unknown }).disabled : undefined;
  if (!Array.isArray(list)) return { disabled: [] };
  const ids = new Set<string>();
  for (const id of list) {
    if (typeof id === "string" && PROVIDER_ID.test(id)) ids.add(id);
    if (ids.size >= MAX_PROVIDERS) break;
  }
  return { disabled: [...ids].sort() };
}

function apply(state: ProviderSwitchState): void {
  disabled = new Set(state.disabled);
}

/**
 * Loads the stored state. A broken value counts as "every provider on", so it can never stop the gateway.
 *
 * @param pool PostgreSQL pool.
 * @returns The loaded state.
 */
export async function loadProviderSwitch(pool: object): Promise<ProviderSwitchState> {
  const sql = pool as unknown as Pool;
  let state: ProviderSwitchState = { disabled: [] };
  try {
    const row = (await sql`SELECT value FROM store_settings WHERE key = ${SETTING_KEY}`)[0];
    if (row !== undefined) state = parseProviderSwitch(JSON.parse(String(row.value)));
  } catch {
    state = { disabled: [] };
  }
  apply(state);
  return state;
}

/**
 * Turns one provider on or off and stores the result. New requests see it at once.
 *
 * @param pool PostgreSQL pool.
 * @param providerId Built-in provider id or custom provider slug.
 * @param enabled True to switch on, false to switch off.
 * @returns The new state.
 */
export async function setProviderEnabled(pool: object, providerId: string, enabled: boolean): Promise<ProviderSwitchState> {
  const next = new Set(disabled);
  if (enabled) next.delete(providerId);
  else next.add(providerId);
  const state = parseProviderSwitch({ disabled: [...next] });
  const sql = pool as unknown as Pool;
  await sql`INSERT INTO store_settings (key, value) VALUES (${SETTING_KEY}, ${JSON.stringify(state)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  apply(state);
  return state;
}

/**
 * Replaces the in-memory state without touching the database. For tests.
 *
 * @param ids Providers to switch off.
 */
export function setDisabledProvidersForTests(ids: readonly string[]): void {
  apply(parseProviderSwitch({ disabled: ids }));
}
