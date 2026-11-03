import { describe, expect, test } from "bun:test";

import { hashConsolePassword, isCommonConsolePassword, isWeakConsolePassword, strongConsolePasswordProblem } from "./console-password.js";

describe("console password strength", () => {
  test("flags commonly guessed passwords", () => {
    expect(isCommonConsolePassword("admin123")).toBe(true);
    expect(isCommonConsolePassword("Admin123")).toBe(true);
    expect(isCommonConsolePassword("v9#Lq2!rT8wz")).toBe(false);
  });

  test("detects a weak stored password from its hash only", async () => {
    expect(await isWeakConsolePassword(await hashConsolePassword("admin123"))).toBe(true);
    expect(await isWeakConsolePassword(await hashConsolePassword("v9#Lq2!rT8wz-unique"))).toBe(false);
    expect(await isWeakConsolePassword(null)).toBe(false);
  });

  test("requires length and rejects guessable passwords for production", () => {
    expect(strongConsolePasswordProblem("short")).not.toBeNull();
    expect(strongConsolePasswordProblem("password123")).not.toBeNull();
    expect(strongConsolePasswordProblem("v9#Lq2!rT8wz-unique")).toBeNull();
  });
});
