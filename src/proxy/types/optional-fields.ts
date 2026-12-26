// Optional request fields an upstream may reject, which the router can drop and retry without.
// Shared by error capture (which must not keep provider text) and the compatibility retry.

/** Sampling knobs: optional, and some upstreams (reasoning models) only accept their default. */
export const SAMPLING_FIELDS: ReadonlySet<string> = new Set(["temperature", "top_p", "top_k", "presence_penalty", "frequency_penalty"]);

const KNOWN_OPTIONAL = [
  "prompt_cache_options", "prompt_cache_breakpoint", "reasoning.max_tokens", "reasoning.effort", "reasoning_effort", "output_config.effort",
  "response_format", "parallel_tool_calls", "tool_choice", "stream_options", ...SAMPLING_FIELDS,
];

const NAMED_FIELD = /(?:unsupported parameter|parameter unsupported|unknown parameter|invalid parameter|unsupported field|unknown field|unsupported value)[:\s]+["'`]?([a-z][a-z0-9_.-]*)/i;

/**
 * The optional field an upstream error names, if any. Only names from the router's own
 * allowlist are returned, so no provider text leaves this function.
 *
 * @param rawMessage Untrusted upstream error message.
 * @param param Structured `param` from the error body, when the provider sends one.
 * @returns A known optional field name, or null.
 */
export function rejectedOptionalField(rawMessage: string | null | undefined, param?: string | null): string | null {
  const candidates: string[] = [];
  if (typeof param === "string") candidates.push(param.trim().toLowerCase());
  const message = (rawMessage ?? "").toLowerCase();
  const named = message.match(NAMED_FIELD)?.[1];
  if (named !== undefined) candidates.push(named);
  for (const candidate of candidates) if (KNOWN_OPTIONAL.includes(candidate)) return candidate;
  // Names no field: the model always thinks and refuses effort "none".
  if (message.includes("thinking cannot be disabled")) return "reasoning_effort";
  return KNOWN_OPTIONAL.find((field) => new RegExp(`(?:^|[^a-z0-9_])${field.replace(".", "\\.")}(?:$|[^a-z0-9_])`).test(message)) ?? null;
}
