/** A Bot API failure. The message never contains the bot token. */
export class TelegramApiError extends Error {
  readonly code: number;
  readonly retryAfterSeconds: number | null;

  constructor(method: string, code: number, description: string, retryAfterSeconds: number | null) {
    super(`telegram ${method} failed (${code}): ${description}`);
    this.name = "TelegramApiError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** One inline keyboard button: either a callback or a link. */
export interface InlineButton {
  readonly text: string;
  readonly callback_data?: string;
  readonly url?: string;
  /** Copies text to the clipboard when pressed, 1-256 characters. */
  readonly copy_text?: { readonly text: string };
  /** Button color in supporting clients. */
  readonly style?: "danger" | "success" | "primary";
  /** Animated custom emoji drawn before the text; set by `withButtonIcons`, not by screens. */
  readonly icon_custom_emoji_id?: string;
}

/** Inline keyboard rows. */
export type Keyboard = ReadonlyArray<ReadonlyArray<InlineButton>>;

/** The Bot API surface the bot uses. */
export interface TelegramClient {
  call<T = unknown>(method: string, params?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<T>;
  /** Downloads a file a user sent to the bot. Its URL holds the token, so it stays on the server. */
  download?(fileId: string): Promise<Uint8Array>;
}

/** Generated images must be uploaded as multipart; a `photoBase64` param selects this. */
function photoForm(params: Readonly<Record<string, unknown>>, photoBase64: string): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(params)) {
    form.set(name, typeof value === "string" ? value : JSON.stringify(value));
  }
  form.set("photo", new Blob([Buffer.from(photoBase64, "base64")], { type: "image/png" }), "qris.png");
  return form;
}

/**
 * Creates a minimal Bot API client on native fetch.
 *
 * @param token Bot token; only ever placed in the request URL.
 * @param fetchImpl Injectable fetch for tests.
 * @returns The client.
 */
export function createTelegramClient(token: string, fetchImpl: typeof fetch = fetch): TelegramClient {
  const client: TelegramClient = {
    async download(fileId) {
      const file = await client.call<{ file_path?: string }>("getFile", { file_id: fileId });
      if (file.file_path === undefined) throw new TelegramApiError("getFile", 404, "file has no path", null);
      const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (response === null || !response.ok) throw new TelegramApiError("download", response?.status ?? 0, "file download failed", null);
      return new Uint8Array(await response.arrayBuffer());
    },
    async call<T>(method: string, params: Readonly<Record<string, unknown>> = {}, signal?: AbortSignal): Promise<T> {
      let response: Response;
      try {
        const { photoBase64, ...rest } = params;
        response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, typeof photoBase64 === "string"
          ? { method: "POST", body: photoForm(rest, photoBase64), signal }
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(rest), signal });
      } catch (error) {
        // Network errors can echo the URL, which contains the token.
        const aborted = error instanceof Error && error.name === "AbortError";
        if (aborted) throw error;
        throw new TelegramApiError(method, 0, "network error", null);
      }
      const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } } | null;
      if (body?.ok === true) return body.result as T;
      throw new TelegramApiError(method, body?.error_code ?? response.status, body?.description ?? "invalid response", body?.parameters?.retry_after ?? null);
    },
  };
  return client;
}
