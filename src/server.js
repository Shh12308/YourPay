import Fastify from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";

import paymentIntentRoutes from "./modules/payment-intents/routes.js";
import customerRoutes from "./modules/customers/routes.js";
import apiKeyRoutes from "./modules/api-keys/routes.js";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { createHealthResponse } from "./modules/health/health.js";
import authRoutes from "./modules/auth/routes.js";

const app = Fastify({
  logger: true,
  bodyLimit: 1_048_576
});

app.decorateRequest("apiKey", null);

// Allow requests from the official YourPay dashboard.
app.register(cors, {
  origin: ["https://your-pay-dashboard.vercel.app"],
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Idempotency-Key"
  ]
});

// Register authentication and security plugins.
app.register(jwt, {
  secret: config.jwtSecret
});

app.register(rateLimit, {
  max: 100,
  timeWindow: "1 minute"
});

// API information.
app.get("/", async () => ({
  name: "YourPay API",
  version: "2.0.0",
  status: "running"
}));

// Health check.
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

// Merchant authentication routes.
app.register(authRoutes, {
  prefix: "/v1/auth"
});

// Merchant API key management routes.
app.register(apiKeyRoutes, {
  prefix: "/v1/api-keys"
});

// Merchant customer API routes.
app.register(customerRoutes, {
  prefix: "/v1/customers"
});

// Merchant payment intent API routes.
app.register(paymentIntentRoutes, {
  prefix: "/v1/payment-intents"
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
