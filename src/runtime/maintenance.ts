/** Maintenance mode as the API sees it: while on, only the listed keys are let in. */
export interface MaintenanceGate {
  readonly enabled: boolean;
  readonly allowKeyIds: readonly string[];
}

export const MAINTENANCE_MESSAGE = "Oh My Omop is under maintenance. API keys are paused for now; we will announce in the Telegram bot when it is back.";

let gate: MaintenanceGate = { enabled: false, allowKeyIds: [] };
let allowed = new Set<string>();

/**
 * Replaces the gate the API checks. Takes effect on the next request.
 *
 * @param next New state.
 */
export function setMaintenanceGate(next: MaintenanceGate): void {
  gate = { enabled: next.enabled, allowKeyIds: [...next.allowKeyIds] };
  allowed = new Set(gate.allowKeyIds);
}

/**
 * Whether maintenance stops this key.
 *
 * @param keyId API key id.
 * @returns True while maintenance is on and the key is not an admin key.
 */
export function blockedByMaintenance(keyId: string): boolean {
  return gate.enabled && !allowed.has(keyId);
}
