
import { createHash } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { requireApiKey } from "../api-keys/auth.js";
import { pool } from "../../db/pool.js";
import { getPaymentProvider } from "../payments/providers/registry.js";
import type { PaymentOutcome } from "../payments/providers/types.js";
import {
  assertPaymentIntentTransition,
  canTransitionPaymentIntent,
  type PaymentIntentStatus,
} from "../payments/state.js";

const createPaymentIntentSchema = z.object({
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  customerId: z.string().uuid().optional(),
  description: z.string().trim().max(500).optional(),
  metadata: z.record(z.string(), z.unknown()).default({})
});

const idSchema = z.string().uuid();

const confirmSchema = z.object({
  testOutcome: z.enum([
    "succeeded",
    "failed",
    "requires_action"
  ]).default("succeeded")
});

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

  // Confirm a payment intent.
  app.post("/:id/confirm", async (request, reply) => {
    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    // Live payments are deliberately disabled.
    if (apiKey.mode !== "test") {
      return reply.code(501).send({
        error: "Live payment processing is not configured"
      });
    }

    const params = request.params as { id: string };
    const parsedId = idSchema.safeParse(params.id);

    if (!parsedId.success) {
      return reply.code(400).send({
        error: "Invalid payment intent ID"
      });
    }

    const idempotencyKey = request.headers["idempotency-key"];

    if (
      typeof idempotencyKey !== "string" ||
      idempotencyKey.length < 1 ||
      idempotencyKey.length > 255 ||
      !/^[\x21-\x7E]+$/.test(idempotencyKey)
    ) {
      return reply.code(400).send({
        error: "A valid Idempotency-Key header is required"
      });
    }

    const parsedBody = confirmSchema.safeParse(request.body ?? {});

    if (!parsedBody.success) {
      return reply.code(400).send({
        error: "Invalid confirmation details"
      });
    }

    const testOutcome: PaymentOutcome = parsedBody.data.testOutcome;

    const requestHash = createHash("sha256")
      .update(JSON.stringify({
        paymentIntentId: parsedId.data,
        testOutcome
      }))
      .digest("hex");

    const client = await pool.connect();

    let paymentIntent: {
      id: string;
      amount: string;
      currency: string;
      status: string;
    };

    let attemptId: string | undefined;
    let isRecovery = false;

    try {
      await client.query("BEGIN");

      const intentResult = await client.query(
        `SELECT id, amount, currency, status
         FROM payment_intents
         WHERE id = $1
           AND merchant_id = $2
           AND mode = $3
         FOR UPDATE`,
        [
          parsedId.data,
          apiKey.merchantId,
          apiKey.mode
        ]
      );

      if (intentResult.rowCount === 0) {
        await client.query("ROLLBACK");

        return reply.code(404).send({
          error: "Payment intent not found"
        });
      }

      paymentIntent = intentResult.rows[0];

      // Claim this idempotency key.
      const inserted = await client.query(
        `INSERT INTO idempotency_keys
          (merchant_id, mode, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (merchant_id, mode, idempotency_key)
         DO NOTHING
         RETURNING id`,
        [
          apiKey.merchantId,
          apiKey.mode,
          idempotencyKey,
          requestHash
        ]
      );

      if (inserted.rowCount === 0) {
        const existing = await client.query(
          `SELECT
             ik.request_hash,
             ik.response_status,
             ik.response_body,
             ik.payment_attempt_id,
             pa.status AS attempt_status
           FROM idempotency_keys ik
           LEFT JOIN payment_attempts pa
             ON pa.id = ik.payment_attempt_id
             AND pa.merchant_id = ik.merchant_id
           WHERE ik.merchant_id = $1
             AND ik.mode = $2
             AND ik.idempotency_key = $3
           FOR UPDATE OF ik`,
          [
            apiKey.merchantId,
            apiKey.mode,
            idempotencyKey
          ]
        );

        const record = existing.rows[0];

        if (!record) {
          await client.query("ROLLBACK");

          return reply.code(409).send({
            error: "Idempotency record could not be found"
          });
        }

        if (record.request_hash !== requestHash) {
          await client.query("ROLLBACK");

          return reply.code(409).send({
            error: "Idempotency key was already used with different request details"
          });
        }

        if (
          record.response_status !== null &&
          record.response_status !== undefined &&
          record.response_body !== null &&
          record.response_body !== undefined
        ) {
          await client.query("COMMIT");

          return reply
            .code(record.response_status)
            .send(record.response_body);
        }

        // Only unfinished test attempts can be safely replayed.
        if (
          !record.payment_attempt_id ||
          record.attempt_status !== "created"
        ) {
          await client.query("ROLLBACK");

          return reply.code(409).send({
            error: "This payment attempt cannot be safely recovered automatically"
          });
        }

        attemptId = record.payment_attempt_id;
        isRecovery = true;
      }

      // Validate the transition before changing the payment status.
      if (
        !isRecovery &&
        !canTransitionPaymentIntent(
          paymentIntent.status as PaymentIntentStatus,
          "processing"
        )
      ) {
        await client.query("ROLLBACK");

        return reply.code(409).send({
          error: "Payment intent cannot be confirmed in its current state"
        });
      }

      const amount = Number(paymentIntent.amount);

      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error(
          "Payment amount exceeds supported safe integer range"
        );
      }

      // Reuse the original attempt during recovery.
      if (!isRecovery) {
        const attempt = await client.query(
          `INSERT INTO payment_attempts
            (merchant_id, payment_intent_id, provider, status)
           VALUES ($1, $2, $3, 'created')
           RETURNING id`,
          [
            apiKey.merchantId,
            paymentIntent.id,
            "yourpay_test"
          ]
        );

        attemptId = attempt.rows[0].id;

        await client.query(
          `UPDATE idempotency_keys
           SET payment_attempt_id = $1
           WHERE merchant_id = $2
             AND mode = $3
             AND idempotency_key = $4`,
          [
            attemptId,
            apiKey.merchantId,
            apiKey.mode,
            idempotencyKey
          ]
        );

        // Move the payment into processing.
        await client.query(
          `UPDATE payment_intents
           SET status = 'processing',
               updated_at = now()
           WHERE id = $1
             AND merchant_id = $2`,
          [
            paymentIntent.id,
            apiKey.merchantId
          ]
        );
      }

      await client.query("COMMIT");

      paymentIntent.amount = String(amount);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);

      request.log.error(error);

      return reply.code(500).send({
        error: "Payment confirmation could not be prepared"
      });
    } finally {
      client.release();
    }

    if (!attemptId) {
      request.log.error("Payment attempt ID was not assigned");

      return reply.code(500).send({
        error: "Payment attempt could not be recovered"
      });
    }

    let responseStatus: number;
    let responseBody: Record<string, unknown>;

    try {
      const provider = getPaymentProvider(
        apiKey.mode,
        testOutcome
      );

      const result = await provider.confirmPayment({
        paymentIntentId: paymentIntent.id,
        amount: Number(paymentIntent.amount),
        currency: paymentIntent.currency,
        mode: apiKey.mode,
        idempotencyKey
      });

      const intentStatus: PaymentIntentStatus =
        result.outcome === "succeeded"
          ? "succeeded"
          : result.outcome === "failed"
            ? "failed"
            : "requires_action";

      const attemptStatus =
        result.outcome === "succeeded"
          ? "captured"
          : result.outcome === "failed"
            ? "failed"
            : "requires_action";

      // Validate the final transition before writing the result.
      assertPaymentIntentTransition(
        "processing",
        intentStatus
      );

      const finalClient = await pool.connect();

      try {
        await finalClient.query("BEGIN");

        await finalClient.query(
          `UPDATE payment_attempts
           SET provider_reference = $1,
               status = $2,
               failure_code = $3,
               failure_message = $4,
               updated_at = now()
           WHERE id = $5
             AND merchant_id = $6`,
          [
            result.providerReference,
            attemptStatus,
            result.failureCode ?? null,
            result.failureMessage ?? null,
            attemptId,
            apiKey.merchantId
          ]
        );

        await finalClient.query(
          `UPDATE payment_intents
           SET status = $1,
               updated_at = now()
           WHERE id = $2
             AND merchant_id = $3`,
          [
            intentStatus,
            paymentIntent.id,
            apiKey.merchantId
          ]
        );

        responseStatus = 200;

        responseBody = {
          paymentIntent: {
            id: paymentIntent.id,
            amount: Number(paymentIntent.amount),
            currency: paymentIntent.currency,
            status: intentStatus,
            livemode: false
          },
          paymentAttempt: {
            id: attemptId,
            provider: result.provider,
            providerReference: result.providerReference,
            status: attemptStatus,
            failureCode: result.failureCode ?? null,
            failureMessage: result.failureMessage ?? null
          }
        };

        await finalClient.query(
          `UPDATE idempotency_keys
           SET response_status = $1,
               response_body = $2::jsonb
           WHERE merchant_id = $3
             AND mode = $4
             AND idempotency_key = $5`,
          [
            responseStatus,
            JSON.stringify(responseBody),
            apiKey.merchantId,
            apiKey.mode,
            idempotencyKey
          ]
        );

        await finalClient.query("COMMIT");
      } catch (error) {
        await finalClient.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        finalClient.release();
      }
    } catch (error) {
      request.log.error(error);

      return reply.code(503).send({
        error: "Payment result could not be confirmed",
        paymentIntentId: paymentIntent.id,
        status: "processing"
      });
    }

    return reply.code(responseStatus).send(responseBody);
  });

  // List payment intents.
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

  // Retrieve one payment intent.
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
