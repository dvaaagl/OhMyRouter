import { describe, expect, test } from "bun:test";
import { parseOAuthCallbackValue } from "./login-session.js";
import { AnthropicOAuthDriver, ANTHROPIC_OAUTH_MANUAL_REDIRECT_URI } from "./drivers/anthropic.js";

describe("parseOAuthCallbackValue", () => {
  test("reads the code#state string Claude's code page shows", () => {
    expect(parseOAuthCallbackValue("  abc123#st-9  ")).toEqual({ code: "abc123", state: "st-9" });
  });
  test("still reads a full callback URL", () => {
    expect(parseOAuthCallbackValue("http://localhost:1455/auth/callback?code=x1&state=s1")).toEqual({ code: "x1", state: "s1", error: undefined });
  });
  test("ignores a bare word without a state", () => {
    expect(parseOAuthCallbackValue("justacode")).toEqual({});
  });
});

describe("Anthropic OAuth start", () => {
  test("always uses the manual code redirect", async () => {
    const driver = new AnthropicOAuthDriver();
    const start = await driver.start({ providerId: "claude-code", redirectUri: "http://127.0.0.1:54545/callback", state: "s", codeChallenge: "c", flow: "browser" });
    expect(new URL(start.authorizationUrl).searchParams.get("redirect_uri")).toBe(ANTHROPIC_OAUTH_MANUAL_REDIRECT_URI);
  });
});
