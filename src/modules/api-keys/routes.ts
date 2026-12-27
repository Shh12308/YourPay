
import { createHmac, randomBytes } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { config } from "../../config.js";
import { pool } from "../../db/pool.js";

type AuthClaims = {
  sub: string;
  merchantId: string;
  role: string;
};

const createKeySchema = z.object({
  name: z.string().trim().min(2).max(80),
  mode: z.enum(["test", "live"])
});

const idSchema = z.string().uuid();

function hashApiKey(apiKey: string): string {
  return createHmac("sha256", config.apiKeyPepper)
    .update(apiKey)
    .digest("hex");
}

const apiKeyRoutes: FastifyPluginAsync = async (app) => {
  // All key-management routes require a valid merchant login.
  app.addHook("preHandler", async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.code(401).send({
        error: "Authentication required"
      });
    }

    const claims = request.user as AuthClaims;

    if (!claims.merchantId || !claims.sub) {
      return reply.code(401).send({
        error: "Invalid authentication token"
      });
    }

    if (!["owner", "admin", "developer"].includes(claims.role)) {
      return reply.code(403).send({
        error: "You do not have permission to manage API keys"
      });
    }
  });

  // Create a key. The full secret is returned only in this response.
  app.post("/", async (request, reply) => {
    const parsed = createKeySchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Provide a valid key name and mode"
      });
    }

    const claims = request.user as AuthClaims;
    const { name, mode } = parsed.data;

    if (mode === "live") {
      const merchant = await pool.query(
        "SELECT status FROM merchants WHERE id = $1",
        [claims.merchantId]
      );

      if (merchant.rows[0]?.status !== "active") {
        return reply.code(403).send({
          error: "Live keys are available only to active merchants"
        });
      }
    }

    const secret = randomBytes(32).toString("base64url");
    const apiKey = `yp_${mode}_${secret}`;
    const keyPrefix = apiKey.slice(0, 16);
    const keyHash = hashApiKey(apiKey);

    const result = await pool.query(
      `INSERT INTO api_keys
        (merchant_id, name, key_prefix, key_hash, mode, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, key_prefix, mode, created_at`,
      [
        claims.merchantId,
        name,
        keyPrefix,
        keyHash,
        mode,
        claims.sub
      ]
    );

    return reply.code(201).send({
      ...result.rows[0],
      secret: apiKey,
      warning: "Copy this secret now. It will not be shown again."
    });
  });

  // List keys without exposing their secrets or hashes.
  app.get("/", async (request) => {
    const claims = request.user as AuthClaims;

    const result = await pool.query(
      `SELECT
        id,
        name,
        key_prefix,
        mode,
        last_used_at,
        expires_at,
        revoked_at,
        created_at
       FROM api_keys
       WHERE merchant_id = $1
       ORDER BY created_at DESC`,
      [claims.merchantId]
    );

    return { data: result.rows };
  });

  // Revoke a key. Revocation is permanent.
  app.delete("/:id", async (request, reply) => {
    const claims = request.user as AuthClaims;
    const params = request.params as { id: string };
    const parsedId = idSchema.safeParse(params.id);

    if (!parsedId.success) {
      return reply.code(400).send({
        error: "Invalid API key ID"
      });
    }

    const result = await pool.query(
      `UPDATE api_keys
       SET revoked_at = now()
       WHERE id = $1
         AND merchant_id = $2
         AND revoked_at IS NULL
       RETURNING id`,
      [parsedId.data, claims.merchantId]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        error: "API key not found or already revoked"
      });
    }

    return {
      id: result.rows[0].id,
      revoked: true
    };
  });
};

export default apiKeyRoutes;
