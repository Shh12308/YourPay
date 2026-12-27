
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { requireApiKey } from "../api-keys/auth.js";
import { pool } from "../../db/pool.js";

const createCustomerSchema = z.object({
  email: z.string().trim().email().max(254).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  externalReference: z.string().trim().min(1).max(120).optional()
});

const customerIdSchema = z.string().uuid();

const customerRoutes: FastifyPluginAsync = async (app) => {
  // Every customer endpoint requires a valid API key.
  app.addHook("preHandler", requireApiKey);

  // Create a customer.
  app.post("/", async (request, reply) => {
    const parsed = createCustomerSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid customer details"
      });
    }

    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    const { email, name, externalReference } = parsed.data;

    try {
      const result = await pool.query(
        `INSERT INTO customers
          (merchant_id, email, name, external_reference)
         VALUES ($1, $2, $3, $4)
         RETURNING
          id,
          email,
          name,
          external_reference AS "externalReference",
          created_at AS "createdAt"`,
        [
          apiKey.merchantId,
          email ?? null,
          name ?? null,
          externalReference ?? null
        ]
      );

      return reply.code(201).send({
        customer: result.rows[0]
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        return reply.code(409).send({
          error: "A customer with this external reference already exists"
        });
      }

      request.log.error(error);

      return reply.code(500).send({
        error: "Customer could not be created"
      });
    }
  });

  // List customers belonging to the authenticated merchant.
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
        email,
        name,
        external_reference AS "externalReference",
        created_at AS "createdAt"
       FROM customers
       WHERE merchant_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [apiKey.merchantId, parsed.data.limit]
    );

    return {
      data: result.rows
    };
  });

  // Retrieve one customer belonging to the authenticated merchant.
  app.get("/:id", async (request, reply) => {
    const apiKey = request.apiKey;

    if (!apiKey) {
      return reply.code(401).send({
        error: "API key authentication required"
      });
    }

    const params = request.params as { id: string };
    const parsedId = customerIdSchema.safeParse(params.id);

    if (!parsedId.success) {
      return reply.code(400).send({
        error: "Invalid customer ID"
      });
    }

    const result = await pool.query(
      `SELECT
        id,
        email,
        name,
        external_reference AS "externalReference",
        created_at AS "createdAt"
       FROM customers
       WHERE id = $1
         AND merchant_id = $2`,
      [parsedId.data, apiKey.merchantId]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        error: "Customer not found"
      });
    }

    return {
      customer: result.rows[0]
    };
  });
};

export default customerRoutes;
