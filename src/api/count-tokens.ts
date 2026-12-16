import { estimateRequestTokens } from "../runtime/key.js";

/** Anthropic bills an image by its pixels, about 1,600 tokens at most, not by its base64 size. */
const IMAGE_TOKENS = 1_600;

/**
 * Estimates the input tokens of an Anthropic Messages request without calling a provider.
 *
 * @param body Messages request body.
 * @returns Estimated tokens, or an error message when the body is not a Messages request.
 */
export function countMessageTokens(body: unknown): number | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Request body must be a JSON object";
  const { model, messages, system, tools } = body as Record<string, unknown>;
  if (typeof model !== "string" || model.trim() === "") return "model is required";
  if (!Array.isArray(messages) || messages.length === 0) return "messages must be a non-empty list";
  let images = 0;
  const strip = (value: unknown, depth = 0): unknown => {
    if (depth > 32 || typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) return value.map((item) => strip(item, depth + 1));
    const record = value as Record<string, unknown>;
    if (record.type === "image") {
      images += 1;
      return null;
    }
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, strip(item, depth + 1)]));
  };
  const text = strip({ messages, ...(system === undefined ? {} : { system }), ...(tools === undefined ? {} : { tools }) }) as Record<string, unknown>;
  return estimateRequestTokens(text) + images * IMAGE_TOKENS;
}
