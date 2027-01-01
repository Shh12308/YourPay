
import type { FastifyPluginAsync } from "fastify";
import { pool } from "../../db/pool.js";

const dashboardRoutes: FastifyPluginAsync = async (app) => {
  // Dashboard overview
  app.get("/overview", async (request, reply) => {
    let token: {
      sub: string;
      merchantId: string;
    };

    try {
      token = await request.jwtVerify<{
        sub: string;
        merchantId: string;
      }>();
    } catch {
      return reply.code(401).send({
        error: "Authentication required"
      });
    }

    try {
      const accountResult = await pool.query(
        `SELECT 1
         FROM merchant_users u
         JOIN merchants m ON m.id = u.merchant_id
         WHERE u.id = $1
           AND m.id = $2
           AND u.status = 'active'
           AND m.status NOT IN ('suspended', 'closed')
         LIMIT 1`,
        [token.sub, token.merchantId]
      );

      if (accountResult.rowCount === 0) {
        return reply.code(401).send({
          error: "Merchant account is unavailable"
        });
      }

      const [totalsResult, customerResult, recentResult] =
        await Promise.all([
          pool.query(
            `SELECT
               currency,
               COUNT(*) FILTER (
                 WHERE status = 'succeeded'
               )::int AS successful_payments,
               COUNT(*) FILTER (
                 WHERE status = 'failed'
               )::int AS failed_payments,
               COALESCE(
                 SUM(amount) FILTER (
                   WHERE status = 'succeeded'
                 ),
                 0
               )::text AS total_processed
             FROM payment_intents
             WHERE merchant_id = $1
               AND mode = 'test'
             GROUP BY currency
             ORDER BY currency`,
            [token.merchantId]
          ),
          pool.query(
            `SELECT COUNT(*)::int AS total
             FROM customers
             WHERE merchant_id = $1`,
            [token.merchantId]
          ),
          pool.query(
            `SELECT
               p.id,
               p.amount::text AS amount,
               p.currency,
               p.status,
               p.description,
               p.customer_id AS "customerId",
               c.name AS "customerName",
               c.email AS "customerEmail",
               p.created_at AS "createdAt"
             FROM payment_intents p
             LEFT JOIN customers c
               ON c.id = p.customer_id
              AND c.merchant_id = p.merchant_id
             WHERE p.merchant_id = $1
               AND p.mode = 'test'
             ORDER BY p.created_at DESC
             LIMIT 5`,
            [token.merchantId]
          )
        ]);

      return reply.send({
        mode: "test",
        customers: customerResult.rows[0].total,
        currencies: totalsResult.rows,
        recentPayments: recentResult.rows
      });
    } catch (error) {
      request.log.error(error);
      return reply.code(500).send({
        error: "Dashboard data could not be loaded"
      });
    }
  });

  // List payments
  app.get<{
    Querystring: {
      page?: string;
      limit?: string;
      status?: string;
      search?: string;
    };
  }>("/payments", async (request, reply) => {
    let token: {
      sub: string;
      merchantId: string;
    };

    try {
      token = await request.jwtVerify<{
        sub: string;
        merchantId: string;
      }>();
    } catch {
      return reply.code(401).send({
        error: "Authentication required"
      });
    }

    try {
      const accountResult = await pool.query(
        `SELECT 1
         FROM merchant_users u
         JOIN merchants m ON m.id = u.merchant_id
         WHERE u.id = $1
           AND m.id = $2
           AND u.status = 'active'
           AND m.status NOT IN ('suspended', 'closed')
         LIMIT 1`,
        [token.sub, token.merchantId]
      );

      if (accountResult.rowCount === 0) {
        return reply.code(401).send({
          error: "Merchant account is unavailable"
        });
      }

      const page = Math.max(
        1,
        Math.floor(Number(request.query.page) || 1)
      );

      const limit = Math.min(
        100,
        Math.max(
          1,
          Math.floor(Number(request.query.limit) || 20)
        )
      );

      const offset = (page - 1) * limit;

      const allowedStatuses = [
        "requires_payment_method",
        "requires_confirmation",
        "processing",
        "requires_action",
        "succeeded",
        "cancelled",
        "failed"
      ];

      const status = request.query.status?.trim();

      if (status && !allowedStatuses.includes(status)) {
        return reply.code(400).send({
          error: "Invalid payment status"
        });
      }

      const search = request.query.search?.trim() || null;

      const values = [
        token.merchantId,
        status || null,
        search ? `%${search}%` : null
      ];

      const whereClause = `
        WHERE p.merchant_id = $1
          AND p.mode = 'test'
          AND ($2::text IS NULL OR p.status = $2)
          AND (
            $3::text IS NULL
            OR p.id::text ILIKE $3
            OR COALESCE(c.name, '') ILIKE $3
            OR COALESCE(c.email, '') ILIKE $3
          )
      `;

      const [paymentsResult, countResult] = await Promise.all([
        pool.query(
          `SELECT
             p.id,
             p.amount::text AS amount,
             p.currency,
             p.status,
             p.description,
             p.customer_id AS "customerId",
             c.name AS "customerName",
             c.email AS "customerEmail",
             p.created_at AS "createdAt",
             p.updated_at AS "updatedAt"
           FROM payment_intents p
           LEFT JOIN customers c
             ON c.id = p.customer_id
            AND c.merchant_id = p.merchant_id
           ${whereClause}
           ORDER BY p.created_at DESC
           LIMIT $4
           OFFSET $5`,
          [...values, limit, offset]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS total
           FROM payment_intents p
           LEFT JOIN customers c
             ON c.id = p.customer_id
            AND c.merchant_id = p.merchant_id
           ${whereClause}`,
          values
        )
      ]);

      const total = countResult.rows[0].total;

      return reply.send({
        mode: "test",
        payments: paymentsResult.rows,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (error) {
      request.log.error(error);
      return reply.code(500).send({
        error: "Payments could not be loaded"
      });
    }
  });

  // Create a test payment from the dashboard
  app.post<{
    Body: {
      amount?: unknown;
      currency?: unknown;
      description?: unknown;
    };
  }>("/payments", async (request, reply) => {
    let token: {
      sub: string;
      merchantId: string;
    };

    try {
      token = await request.jwtVerify<{
        sub: string;
        merchantId: string;
      }>();
    } catch {
      return reply.code(401).send({
        error: "Authentication required"
      });
    }

    const { amount, currency, description } = request.body ?? {};

    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount <= 0
    ) {
      return reply.code(400).send({
        error: "Amount must be a positive whole number in the smallest currency unit"
      });
    }

    if (
      typeof currency !== "string" ||
      !/^[A-Za-z]{3}$/.test(currency.trim())
    ) {
      return reply.code(400).send({
        error: "Currency must be a three-letter currency code"
      });
    }

    if (
      description !== undefined &&
      description !== null &&
      (typeof description !== "string" || description.length > 500)
    ) {
      return reply.code(400).send({
        error: "Description must be a string of 500 characters or fewer"
      });
    }

    try {
      const accountResult = await pool.query(
        `SELECT 1
         FROM merchant_users u
         JOIN merchants m ON m.id = u.merchant_id
         WHERE u.id = $1
           AND m.id = $2
           AND u.status = 'active'
           AND m.status NOT IN ('suspended', 'closed')
         LIMIT 1`,
        [token.sub, token.merchantId]
      );

      if (accountResult.rowCount === 0) {
        return reply.code(401).send({
          error: "Merchant account is unavailable"
        });
      }

      const paymentResult = await pool.query(
        `INSERT INTO payment_intents (
           merchant_id,
           amount,
           currency,
           description,
           metadata,
           mode
         )
         VALUES ($1, $2, $3, $4, '{}'::jsonb, 'test')
         RETURNING
           id,
           amount::text AS amount,
           currency,
           status,
           description,
           metadata,
           customer_id AS "customerId",
           created_at AS "createdAt",
           updated_at AS "updatedAt"`,
        [
          token.merchantId,
          amount,
          currency.trim().toUpperCase(),
          typeof description === "string" ? description.trim() || null : null
        ]
      );

      return reply.code(201).send({
        mode: "test",
        paymentIntent: paymentResult.rows[0]
      });
    } catch (error) {
      request.log.error(error);
      return reply.code(500).send({
        error: "Test payment could not be created"
      });
    }
  });

  // Retrieve one payment and its attempts
  app.get<{ Params: { id: string } }>(
    "/payments/:id",
    async (request, reply) => {
      let token: {
        sub: string;
        merchantId: string;
      };

      try {
        token = await request.jwtVerify<{
          sub: string;
          merchantId: string;
        }>();
      } catch {
        return reply.code(401).send({
          error: "Authentication required"
        });
      }

      const id = request.params.id;

      const uuidPattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

      if (!uuidPattern.test(id)) {
        return reply.code(400).send({
          error: "Invalid payment ID"
        });
      }

      try {
        const accountResult = await pool.query(
          `SELECT 1
           FROM merchant_users u
           JOIN merchants m ON m.id = u.merchant_id
           WHERE u.id = $1
             AND m.id = $2
             AND u.status = 'active'
             AND m.status NOT IN ('suspended', 'closed')
           LIMIT 1`,
          [token.sub, token.merchantId]
        );

        if (accountResult.rowCount === 0) {
          return reply.code(401).send({
            error: "Merchant account is unavailable"
          });
        }

        const paymentResult = await pool.query(
          `SELECT
             p.id,
             p.amount::text AS amount,
             p.currency,
             p.status,
             p.description,
             p.metadata,
             p.customer_id AS "customerId",
             c.name AS "customerName",
             c.email AS "customerEmail",
             p.created_at AS "createdAt",
             p.updated_at AS "updatedAt"
           FROM payment_intents p
           LEFT JOIN customers c
             ON c.id = p.customer_id
            AND c.merchant_id = p.merchant_id
           WHERE p.id = $1
             AND p.merchant_id = $2
             AND p.mode = 'test'
           LIMIT 1`,
          [id, token.merchantId]
        );

        if (paymentResult.rowCount === 0) {
          return reply.code(404).send({
            error: "Payment not found"
          });
        }

        const attemptsResult = await pool.query(
          `SELECT
             id,
             provider,
             provider_reference AS "providerReference",
             status,
             failure_code AS "failureCode",
             failure_message AS "failureMessage",
             created_at AS "createdAt",
             updated_at AS "updatedAt"
           FROM payment_attempts
           WHERE payment_intent_id = $1
             AND merchant_id = $2
           ORDER BY created_at ASC`,
          [id, token.merchantId]
        );

        return reply.send({
          mode: "test",
          payment: paymentResult.rows[0],
          attempts: attemptsResult.rows
        });
      } catch (error) {
        request.log.error(error);
        return reply.code(500).send({
          error: "Payment details could not be loaded"
        });
      }
    }
  );
};

export default dashboardRoutes;
