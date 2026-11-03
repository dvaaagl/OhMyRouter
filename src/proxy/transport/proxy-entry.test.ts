import { describe, expect, test } from "bun:test";

import { proxyUrl, redactProxyLogin } from "./proxy-entry.js";

describe("proxy entries", () => {
  test("includes an escaped login", () => {
    expect(proxyUrl({ protocol: "http", host: "1.2.3.4", port: 8080, username: "u@x", password: "p:w/" })).toBe("http://u%40x:p%3Aw%2F@1.2.3.4:8080");
    expect(new URL(proxyUrl({ protocol: "socks5", host: "h", port: 1, username: "u", password: "p" })).password).toBe("p");
  });

  test("leaves a proxy without a login unchanged", () => {
    expect(proxyUrl({ protocol: "http", host: "h", port: 1 })).toBe("http://h:1");
  });

  test("redacts logins from errors", () => {
    expect(redactProxyLogin("failed http://u:s3cret@h:1 s3cret", { password: "s3cret" })).toBe("failed http://***@h:1 ***");
  });
});
