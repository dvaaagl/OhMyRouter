import { expect, test } from "bun:test";
import { DEFAULT_MEDIA_SETTINGS, MediaEndpoints, mediaKindOf, parseMediaSettings, reportedTokens } from "./media-endpoints.js";

test("only the exact media paths match", () => {
  expect(mediaKindOf("/v1/images/generations?x=1")).toBe("images");
  expect(mediaKindOf("/v1/completions")).toBeNull();
  expect(mediaKindOf("/v1/embeddings/extra")).toBeNull();
});

test("everything is off by default and bad settings are refused", () => {
  expect(Object.values(DEFAULT_MEDIA_SETTINGS).some((entry) => entry.enabled)).toBe(false);
  expect(parseMediaSettings(DEFAULT_MEDIA_SETTINGS)).toEqual(DEFAULT_MEDIA_SETTINGS);
  expect(parseMediaSettings({})).toBeString();
  expect(parseMediaSettings({ ...DEFAULT_MEDIA_SETTINGS, images: { enabled: true, minTokens: -1 } })).toContain("images.minTokens");
});

test("reads usage in both naming styles", () => {
  expect(reportedTokens({ usage: { prompt_tokens: 8, total_tokens: 8 } })).toEqual({ input: 8, output: 0 });
  expect(reportedTokens({ usage: { input_tokens: 5, output_tokens: 90 } })).toEqual({ input: 5, output: 90 });
  expect(reportedTokens({ data: [] })).toBeNull();
  expect(reportedTokens(null)).toBeNull();
});

test("saved settings survive a reload", async () => {
  const rows: Array<Record<string, unknown>> = [];
  const pool = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    if (values.length === 2) rows[0] = { value: values[1] };
    return rows;
  };
  await new MediaEndpoints(pool).save({ ...DEFAULT_MEDIA_SETTINGS, images: { enabled: true, minTokens: 7 } });
  const next = new MediaEndpoints(pool);
  await next.load();
  expect(next.get("images")).toEqual({ enabled: true, minTokens: 7 });
  expect(next.get("speech").enabled).toBe(false);
});
