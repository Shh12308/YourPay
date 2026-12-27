
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { requireApiKey } from "../api-keys/auth.js";
import { pool } from "../../db/pool.js";

const createPaymentIntentSchema = z.object({
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  customerId: z.string().uuid().optional(),
  description: z.string().trim().max(500).optional(),
  metadata: z.record(z.string(), z.unknown()).default({})
});

const idSchema = z.string().uuid();

const paymentIntentRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", requireApiKey);

  // Create a payment intent.
  app.post("/", async (request, reply) => {
    const parsed = createPaymentIntentSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid payment intent details"
      });
    }

    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    const {
      amount,
      currency,
      customerId,
      description,
      metadata
    } = parsed.data;

    try {
      const result = await pool.query(
        `INSERT INTO payment_intents
          (merchant_id, customer_id, amount, currency, description, metadata, mode)
         SELECT $1, $2, $3, $4, $5, $6::jsonb, $7
         WHERE $2::uuid IS NULL
            OR EXISTS (
              SELECT 1
              FROM customers
              WHERE id = $2
                AND merchant_id = $1
            )
         RETURNING
          id,
          amount,
          currency,
          status,
          customer_id AS "customerId",
          description,
          metadata,
          created_at AS "createdAt"`,
        [
          apiKey.merchantId,
          customerId ?? null,
          amount,
          currency,
          description ?? null,
          JSON.stringify(metadata),
          apiKey.mode
        ]
      );

      if (result.rowCount === 0) {
        return reply.code(404).send({
          error: "Customer not found"
        });
      }

      return reply.code(201).send({
        paymentIntent: {
          ...result.rows[0],
          livemode: apiKey.mode === "live"
        }
      });
    } catch (error) {
      request.log.error(error);

      return reply.code(500).send({
        error: "Payment intent could not be created"
      });
    }
  });

  // List payment intents for the authenticated merchant and mode.
  app.get("/", async (request, reply) => {
    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    const querySchema = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(50)
    });

    const parsed = querySchema.safeParse(request.query);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid pagination parameters"
      });
    }

    const result = await pool.query(
      `SELECT
        id,
        amount,
        currency,
        status,
        customer_id AS "customerId",
        description,
        metadata,
        created_at AS "createdAt"
       FROM payment_intents
       WHERE merchant_id = $1
         AND mode = $2
       ORDER BY created_at DESC
       LIMIT $3`,
      [
        apiKey.merchantId,
        apiKey.mode,
        parsed.data.limit
      ]
    );

    return {
      data: result.rows.map((intent) => ({
        ...intent,
        livemode: apiKey.mode === "live"
      }))
    };
  });

  // Retrieve one payment intent belonging to the merchant and mode.
  app.get("/:id", async (request, reply) => {
    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    const params = request.params as { id: string };
    const parsedId = idSchema.safeParse(params.id);

    if (!parsedId.success) {
      return reply.code(400).send({
        error: "Invalid payment intent ID"
      });
    }

    const result = await pool.query(
      `SELECT
        id,
        amount,
        currency,
        status,
        customer_id AS "customerId",
        description,
        metadata,
        created_at AS "createdAt"
       FROM payment_intents
       WHERE id = $1
         AND merchant_id = $2
         AND mode = $3`,
      [
        parsedId.data,
        apiKey.merchantId,
        apiKey.mode
      ]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        error: "Payment intent not found"
      });
    }

    return {
      paymentIntent: {
        ...result.rows[0],
        livemode: apiKey.mode === "live"
      }
    };
  });
};

export default paymentIntentRoutes;
