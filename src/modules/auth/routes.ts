
import type { FastifyPluginAsync } from "fastify";
import argon2 from "argon2";
import { z } from "zod";
import { pool } from "../../db/pool.js";

const registerSchema = z.object({
  merchantName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform(v => v.toLowerCase()),
  password: z.string().min(12).max(128)
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform(v => v.toLowerCase()),
  password: z.string().min(1).max(128)
});

const authRoutes: FastifyPluginAsync = async (app) => {
  app.post("/register", async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid registration details"
      });
    }

    const { merchantName, email, password } = parsed.data;
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id
    });

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const merchant = await client.query(
        `INSERT INTO merchants (name, email)
         VALUES ($1, $2)
         RETURNING id, status`,
        [merchantName, email]
      );

      const merchantId = merchant.rows[0].id;

      const user = await client.query(
        `INSERT INTO merchant_users
          (merchant_id, email, password_hash, role)
         VALUES ($1, $2, $3, 'owner')
         RETURNING id, email, role`,
        [merchantId, email, passwordHash]
      );

      await client.query("COMMIT");

      const token = app.jwt.sign(
        {
          sub: user.rows[0].id,
          merchantId,
          role: user.rows[0].role
        },
        { expiresIn: "7d" }
      );

      return reply.code(201).send({
        user: {
          id: user.rows[0].id,
          email: user.rows[0].email,
          role: user.rows[0].role
        },
        merchant: {
          id: merchantId,
          status: merchant.rows[0].status
        },
        accessToken: token,
        tokenType: "Bearer",
        expiresIn: 604800
      });
    } catch (error) {
      await client.query("ROLLBACK");

      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        return reply.code(409).send({
          error: "An account with this email already exists"
        });
      }

      request.log.error(error);

      return reply.code(500).send({
        error: "Registration could not be completed"
      });
    } finally {
      client.release();
    }
  });

  app.post("/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid login details"
      });
    }

    const { email, password } = parsed.data;

    const result = await pool.query(
      `SELECT
        u.id,
        u.merchant_id,
        u.email,
        u.password_hash,
        u.role,
        u.status AS user_status,
        m.status AS merchant_status
       FROM merchant_users u
       JOIN merchants m ON m.id = u.merchant_id
       WHERE lower(u.email) = $1
       LIMIT 1`,
      [email]
    );

    const user = result.rows[0];

    if (
      !user ||
      user.user_status !== "active" ||
      ["suspended", "closed"].includes(user.merchant_status)
    ) {
      return reply.code(401).send({
        error: "Invalid email or password"
      });
    }

    const passwordMatches = await argon2.verify(
      user.password_hash,
      password
    );

    if (!passwordMatches) {
      return reply.code(401).send({
        error: "Invalid email or password"
      });
    }

    await pool.query(
      `UPDATE merchant_users
       SET last_login_at = now(),
           updated_at = now()
       WHERE id = $1`,
      [user.id]
    );

    const token = app.jwt.sign(
      {
        sub: user.id,
        merchantId: user.merchant_id,
        role: user.role
      },
      { expiresIn: "7d" }
    );

    return reply.send({
      user: {
        id: user.id,
        email: user.email,
        role: user.role
      },
      merchant: {
        id: user.merchant_id,
        status: user.merchant_status
      },
      accessToken: token,
      tokenType: "Bearer",
      expiresIn: 604800
    });
  });

  // Retrieve the authenticated user's merchant account.
  app.get("/me", async (request, reply) => {
    try {
      const token = await request.jwtVerify<{
        sub: string;
        merchantId: string;
      }>();

      const result = await pool.query(
        `SELECT
          u.id AS user_id,
          u.email,
          u.role,
          m.id AS merchant_id,
          m.name AS merchant_name,
          m.status AS merchant_status
         FROM merchant_users u
         JOIN merchants m ON m.id = u.merchant_id
         WHERE u.id = $1
           AND m.id = $2
           AND u.status = 'active'
         LIMIT 1`,
        [token.sub, token.merchantId]
      );

      const account = result.rows[0];

      if (!account || ["suspended", "closed"].includes(account.merchant_status)) {
        return reply.code(404).send({
          error: "Merchant account not found or unavailable"
        });
      }

      return reply.send({
        user: {
          id: account.user_id,
          email: account.email,
          role: account.role
        },
        merchant: {
          id: account.merchant_id,
          name: account.merchant_name,
          status: account.merchant_status
        }
      });
    } catch {
      return reply.code(401).send({
        error: "Authentication required"
      });
    }
  });
};

export default authRoutes;
