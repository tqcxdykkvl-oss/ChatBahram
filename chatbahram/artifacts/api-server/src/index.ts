import http from "http";
import app from "./app";
import { logger } from "./lib/logger";
import { initSocketIO } from "./socket";
import { applyAccountIdentityBackfill } from "./lib/account-identity-migration";
import { seedOwnerAccount } from "./lib/seed-owner";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = http.createServer(app);
await applyAccountIdentityBackfill();
await seedOwnerAccount();
initSocketIO(server);
server.listen(port, () => logger.info({ port }, "Server listening"));
