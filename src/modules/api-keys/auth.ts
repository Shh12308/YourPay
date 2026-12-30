
import { createHash, createHmac } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

import { config } from "../../config.js";
import { pool } from "../../db/pool.js";

export type ApiKeyContext = {
  id: string;
  merchantId: string;
  mode: "test" | "live";
};

declare module "fastify" {
  interface FastifyRequest {
    apiKey: ApiKeyContext | null;
  }
}

function hashHmacApiKey(apiKey: string): string {
  return createHmac("sha256", config.apiKeyPepper)
    .update(apiKey)
    .digest("hex");
}

function hashLegacyApiKey(apiKey: string): string {
  return createHash("sha256")
    .update(apiKey)
    .digest("hex");
}

export async function requireApiKey(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const authorization = request.headers.authorization;

  const match = authorization?.match(
    /^Bearer (yp_(?:test|live)_(?:[A-Za-z0-9_-]{43}|[a-fA-F0-9]{64}))$/
  );

  if (!match) {
    return reply.code(401).send({
      error: "Invalid or missing API key"
    });
  }

  const apiKey = match[1];
  const hmacHash = hashHmacApiKey(apiKey);
  const legacyHash = hashLegacyApiKey(apiKey);

  const result = await pool.query(
    `SELECT
      k.id,
      k.merchant_id,
      k.mode,
      m.status AS merchant_status
     FROM api_keys k
     JOIN merchants m ON m.id = k.merchant_id
     WHERE (
       (k.hash_algorithm = 'hmac_sha256' AND k.key_hash = $1)
       OR
       (k.hash_algorithm = 'sha256_legacy' AND k.key_hash = $2)
     )
       AND k.revoked_at IS NULL
       AND (k.expires_at IS NULL OR k.expires_at > now())
     LIMIT 1`,
    [hmacHash, legacyHash]
  );

  const key = result.rows[0];

  if (
    !key ||
    ["suspended", "closed"].includes(key.merchant_status) ||
    (key.mode === "live" && key.merchant_status !== "active")
  ) {
    return reply.code(401).send({
      error: "Invalid or missing API key"
    });
  }

  request.apiKey = {
    id: key.id,
    merchantId: key.merchant_id,
    mode: key.mode
  };

  await pool.query(
    "UPDATE api_keys SET last_used_at = now() WHERE id = $1",
    [key.id]
  );
}
