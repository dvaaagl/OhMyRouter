import { startServer } from "./bootstrap/bootstrap.js";

startServer().catch((error: unknown) => {
  console.error("[cartethyia] startup failed", error);
  // Open database connections would otherwise keep a failed server alive, so a
  // process manager could never see that startup failed.
  process.exit(1);
});
