
import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().min(1).max(65535).default(4242),

  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required"),

  DATABASE_SSL: z
    .enum(["true", "false"])
    .default("false")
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
  databaseSsl: result.data.DATABASE_SSL === "true"
});
