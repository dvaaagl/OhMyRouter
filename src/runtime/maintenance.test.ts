import { afterEach, describe, expect, test } from "bun:test";

import { authenticateApiKey, type ApiKeyPort } from "../api/guard.js";
import { MAINTENANCE_MESSAGE, setMaintenanceGate } from "./maintenance.js";

const port = (id: string): ApiKeyPort => ({
  getBySecret: () => ({ id, active: true, revokedAt: null, suspended: false }) as unknown as ReturnType<ApiKeyPort["getBySecret"]> & object,
  touch: () => {},
});
const request = (): Request => new Request("https://router.test/v1/models", { headers: { authorization: "Bearer omp-x" } });

describe("maintenance gate", () => {
  afterEach(() => setMaintenanceGate({ enabled: false, allowKeyIds: [] }));

  test("customer keys get 503 while admin keys pass", async () => {
    setMaintenanceGate({ enabled: true, allowKeyIds: ["admin"] });
    const customer = await authenticateApiKey(request(), port("tg-1"));
    expect(customer.key).toBeNull();
    expect(customer.response?.status).toBe(503);
    expect(JSON.stringify(await customer.response?.json())).toContain(MAINTENANCE_MESSAGE);
    expect((await authenticateApiKey(request(), port("admin"))).key?.id).toBe("admin");
  });

  test("everyone passes when maintenance is off", async () => {
    setMaintenanceGate({ enabled: false, allowKeyIds: [] });
    expect((await authenticateApiKey(request(), port("tg-1"))).key?.id).toBe("tg-1");
  });
});
