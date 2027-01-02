
import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().min(1).max(65535).default(4242),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  DATABASE_SSL: z
    .enum(["true", "false"])
    .default("false"),

  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must contain at least 32 characters"),

  API_KEY_PEPPER: z
    .string()
    .min(32, "API_KEY_PEPPER must contain at least 32 characters"),

  WEBHOOK_ENCRYPTION_KEY: z
    .string()
    .regex(
      /^[a-fA-F0-9]{64}$/,
      "WEBHOOK_ENCRYPTION_KEY must be exactly 64 hexadecimal characters"
    )
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  console.error("Invalid environment configuration:");
  console.error(result.error.flatten().fieldErrors);
  throw new Error("YourPay configuration is invalid");
}

export const config = Object.freeze({
  nodeEnv: result.data.NODE_ENV,
  port: result.data.PORT,
  databaseUrl: result.data.DATABASE_URL,
  databaseSsl: result.data.DATABASE_SSL === "true",
  jwtSecret: result.data.JWT_SECRET,
  apiKeyPepper: result.data.API_KEY_PEPPER,
  webhookEncryptionKey: Buffer.from(
    result.data.WEBHOOK_ENCRYPTION_KEY,
    "hex"
  )
});
