import { afterEach, describe, expect, test } from "bun:test";
import { createPublicRouter } from "./v1.js";
import { bindConnectionServer } from "./connection-timeout.js";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function serve(handle: () => Promise<unknown>) {
  const app = createPublicRouter({
    apiKeys: { getBySecret: () => ({ id: "k", active: true, revokedAt: null }), touch: () => {} },
    models: { list: () => [] },
    proxy: { handle } as never,
    readiness: () => ({ ok: true }),
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 1,
    fetch(request, bunServer) {
      bindConnectionServer(request, bunServer);
      return app.fetch(request);
    },
  });
  servers.push(server);
  return (body: unknown) => fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
    method: "POST",
    headers: { "x-api-key": "key", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("connection idle timeout", () => {
  test("a slow upstream does not drop a JSON response", async () => {
    const send = serve(async () => {
      await Bun.sleep(2_500);
      return { status: 200, headers: new Headers(), body: { mode: "json", value: { ok: true } } };
    });
    const response = await send({ model: "m", messages: [] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  }, 10_000);

  test("a pause inside a stream does not drop the response", async () => {
    const send = serve(async () => ({
      status: 200,
      headers: new Headers(),
      body: {
        mode: "stream",
        model: "m",
        events: (async function* () {
          yield { type: "message_start", id: "x" };
          yield { type: "text_delta", text: "first" };
          await Bun.sleep(2_500);
          yield { type: "text_delta", text: "second" };
          yield { type: "message_stop", reason: "completed" };
        })(),
      },
    }));
    const text = await (await send({ model: "m", messages: [], stream: true })).text();
    expect(text).toContain("first");
    expect(text).toContain("second");
    expect(text).toContain("[DONE]");
  }, 10_000);
});
