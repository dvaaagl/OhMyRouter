// Sets the console password directly in the database, for use on the server itself.
// Usage: CONSOLE_NEW_PASSWORD='a long random password' bun run console:password
// Without the variable it asks for the password. Every console session is signed out.
import { setConsolePassword, strongConsolePasswordProblem } from "../src/console/services/console-password.js";

const url = Bun.env.DATABASE_URL?.trim();
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const password = (Bun.env.CONSOLE_NEW_PASSWORD ?? prompt("New console password:") ?? "").trim();
const problem = strongConsolePasswordProblem(password);
if (problem !== null) {
  console.error(`Password rejected: ${problem}.`);
  process.exit(1);
}
const pool = new Bun.SQL(url);
try {
  const changed = await setConsolePassword(pool as unknown as Parameters<typeof setConsolePassword>[0], password);
  if (!changed) {
    console.error("The console is not set up yet. Open the console once to create the first password.");
    process.exit(1);
  }
  console.log("Console password changed. All console sessions were signed out.");
} finally {
  await pool.close();
}
