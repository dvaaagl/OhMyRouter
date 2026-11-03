import { describe, expect, test } from "bun:test";
import { createPublicRouter, type PublicDependencies } from "./v1.js";

function dependencies(overrides: Partial<PublicDependencies>): PublicDependencies {
  return {
    apiKeys: {
      async verify() { return null; },
      async touch() {},
    },
    models: { list: () => [] },
    proxy: {
      async handle() {
        throw new Error("unused");
      },
    },
    readiness: () => ({ ok: true }),
    ...overrides,
  } as unknown as PublicDependencies;
}

async function catalog(deps: PublicDependencies): Promise<Response> {
  const router = createPublicRouter(deps);
  return (router as unknown as { handle: (request: Request) => Promise<Response> }).handle(new Request("http://127.0.0.1:12800/v1/catalog"));
}

describe("public catalog", () => {
  test("is readable without an API key", async () => {
    const entry = { id: "openai/gpt-x", provider: "openai", name: null, contextTokens: null };
    const response = await catalog(dependencies({ publicCatalog: { list: () => [entry] } }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ object: "list", data: [entry] });
  });

  test("returns 404 when no catalog is wired", async () => {
    expect((await catalog(dependencies({}))).status).toBe(404);
  });

  test("does not leak the failure when the catalog throws", async () => {
    const response = await catalog(dependencies({
      publicCatalog: { list: () => { throw new Error("secret database detail"); } },
    }));

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret database detail");
  });
});
