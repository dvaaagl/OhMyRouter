import type { PostgresPool } from "../../persistence/pool.js";

/** Passwords that are guessed first by anyone attacking an admin login. */
const WEAK_CONSOLE_PASSWORDS: readonly string[] = [
  "admin", "admin123", "admin1234", "admin12345", "administrator", "password", "password123",
  "12345678", "123456789", "1234567890", "qwerty123", "changeme", "letmein", "welcome123",
  "omop", "omop123", "omop1234", "cartethyia",
];

/** Minimum length for a password set from the command line. */
export const STRONG_CONSOLE_PASSWORD_LENGTH = 12;

/**
 * Hashes a console password. The single place the console password hash is made.
 *
 * @param password Plaintext password.
 * @returns Argon2id hash.
 */
export function hashConsolePassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 });
}

/**
 * Whether a plaintext password is on the commonly guessed list.
 *
 * @param password Plaintext password.
 * @returns True when the password is commonly guessed.
 */
export function isCommonConsolePassword(password: string): boolean {
  return WEAK_CONSOLE_PASSWORDS.includes(password.trim().toLowerCase());
}

/**
 * Whether the stored console password is one of the commonly guessed ones.
 *
 * @param hash Stored hash, or null when the console is not set up.
 * @returns True when the stored password is commonly guessed.
 */
export async function isWeakConsolePassword(hash: string | null): Promise<boolean> {
  if (hash === null || hash === "") return false;
  for (const candidate of WEAK_CONSOLE_PASSWORDS) {
    if (await Bun.password.verify(candidate, hash).catch(() => false)) return true;
  }
  return false;
}

/**
 * Checks a password chosen for production use.
 *
 * @param password Plaintext password.
 * @returns A reason it is rejected, or null when it is acceptable.
 */
export function strongConsolePasswordProblem(password: string): string | null {
  if (password.length < STRONG_CONSOLE_PASSWORD_LENGTH) return `use at least ${STRONG_CONSOLE_PASSWORD_LENGTH} characters`;
  if (isCommonConsolePassword(password)) return "that password is too easy to guess";
  if (/(?:^|[^a-z0-9])(?:change-me|replace-with)/i.test(password)) return "that is a placeholder, not a password";
  return null;
}

/**
 * Replaces the console password and signs out every console session.
 *
 * @param pool PostgreSQL pool.
 * @param password New plaintext password, already checked.
 * @returns Whether the console was set up and the password changed.
 */
export async function setConsolePassword(pool: PostgresPool, password: string): Promise<boolean> {
  const hash = await hashConsolePassword(password);
  const rows = (await pool`UPDATE settings SET password_hash = ${hash}, password_version = password_version + 1, updated_at = now() WHERE id = 1 RETURNING id`) as unknown as unknown[];
  if (rows.length === 0) return false;
  await pool`UPDATE console_sessions SET revoked_at = now() WHERE revoked_at IS NULL`;
  return true;
}
