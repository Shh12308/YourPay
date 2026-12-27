
import Fastify from "fastify";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { createHealthResponse } from "./modules/health/health.js";

const app = Fastify({
  logger: true,
  bodyLimit: 1_048_576
});

app.get("/", async () => ({
  name: "YourPay API",
  version: "2.0.0",
  status: "running"
}));

app.get("/health", async (_request, reply) => {
  try {
    await pool.query("SELECT 1");

    return reply.send({
      ...createHealthResponse(),
      database: "connected"
    });
  } catch {
    return reply.code(503).send({
      status: "error",
      database: "unavailable"
    });
  }
});

let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  app.log.info("Shutting down YourPay...");

  try {
    await app.close();
    await pool.end();
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

try {
  await app.listen({
    port: config.port,
    host: "0.0.0.0"
  });
} catch (error) {
  app.log.error(error);
  await pool.end();
  process.exitCode = 1;
}
