import { describe, expect, test } from "bun:test";
import { forgetMembership, missingChats, parseRequiredChats } from "./join-gate.js";
import type { BotDeps } from "./context.js";

function depsWith(statuses: Record<string, string | Error>, settings: Record<string, string> = {}): { deps: BotDeps; calls: string[] } {
  const calls: string[] = [];
  const deps = {
    client: {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push(`${method}:${String(params.chat_id)}`);
        const status = statuses[String(params.chat_id)];
        if (status instanceof Error) throw status;
        return { status: status ?? "left" };
      },
    },
    store: { getSetting: async (key: string) => settings[key] ?? null },
  } as unknown as BotDeps;
  return { deps, calls };
}

describe("join gate", () => {
  test("parses handles and t.me links, drops junk", () => {
    expect(parseRequiredChats(null)).toEqual(["@omop_channel", "@OmopDiscussions"]);
    expect(parseRequiredChats("https://t.me/omop_channel, t.me/OmopDiscussions @x !!")).toEqual(["@omop_channel", "@OmopDiscussions"]);
  });

  test("lists chats not joined yet; members, admins and restricted members pass", async () => {
    forgetMembership();
    const { deps } = depsWith({ "@omop_channel": "member", "@OmopDiscussions": "left" });
    expect(await missingChats(deps, 1)).toEqual(["@OmopDiscussions"]);
    const joined = depsWith({ "@omop_channel": "administrator", "@OmopDiscussions": "member" });
    expect(await missingChats(joined.deps, 2)).toEqual([]);
  });

  test("a confirmed member is cached, so taps do not call Telegram every time", async () => {
    forgetMembership();
    const { deps, calls } = depsWith({ "@omop_channel": "member", "@OmopDiscussions": "creator" });
    await missingChats(deps, 3);
    await missingChats(deps, 3);
    expect(calls).toHaveLength(2);
  });

  test("a chat the bot cannot read does not lock users out", async () => {
    forgetMembership();
    const { deps } = depsWith({ "@omop_channel": new Error("Bad Request: member list is inaccessible"), "@OmopDiscussions": "member" });
    expect(await missingChats(deps, 4)).toEqual([]);
  });

  test("the gate can be switched off", async () => {
    forgetMembership();
    const { deps, calls } = depsWith({}, { join_gate: "off" });
    expect(await missingChats(deps, 5)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
