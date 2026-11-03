import { decryptWithKey, resolveEncryptionKey } from "../../persistence/crypto.js";

/** Stored connection fields of one proxy. */
export interface ProxyConnectionFields {
  readonly protocol: string;
  readonly host: string;
  readonly port: number;
  readonly username?: string | null;
  readonly password?: string | null;
}

/**
 * Builds the URL a proxy is dialled with, including its login.
 * The result holds a password, so it must never be logged or returned to a client.
 *
 * @param fields Proxy connection fields with a plaintext password.
 * @returns Proxy URL.
 */
export function proxyUrl(fields: ProxyConnectionFields): string {
  const login = fields.username ? `${encodeURIComponent(fields.username)}${fields.password ? `:${encodeURIComponent(fields.password)}` : ""}@` : "";
  const host = fields.host.includes(":") && !fields.host.startsWith("[") ? `[${fields.host}]` : fields.host;
  return `${fields.protocol}://${login}${host}:${fields.port}`;
}

/**
 * Decrypts a stored proxy password.
 *
 * @param encrypted Stored value.
 * @returns The password, or null when none is stored.
 */
export function decryptProxyPassword(encrypted: unknown): string | null {
  return typeof encrypted === "string" && encrypted !== "" ? decryptWithKey(encrypted, resolveEncryptionKey()) : null;
}

/**
 * Removes a proxy login from an error message.
 *
 * @param message Error text.
 * @param fields Proxy whose login may appear in the text.
 * @returns Text that is safe to show.
 */
export function redactProxyLogin(message: string, fields: Pick<ProxyConnectionFields, "password">): string {
  const password = fields.password ?? "";
  const withoutPassword = password === "" ? message : message.replaceAll(password, "***").replaceAll(encodeURIComponent(password), "***");
  return withoutPassword.replace(/\/\/[^/\s@]+@/g, "//***@");
}
