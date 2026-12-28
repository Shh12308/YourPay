import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../db/pool.js", () => ({
  pool: {
    connect: vi.fn(),
    query: vi.fn()
  }
}));
vi.mock("../api-keys/auth.js", () => ({
  requireApiKey: async (request: {
    apiKey: {
      id: string;
      merchantId: string;
      mode: "test" | "live";
    } | null;
  }) => {
    request.apiKey = {
      id: "00000000-0000-4000-8000-000000000010",
      merchantId: "00000000-0000-4000-8000-000000000020",
      mode: "test"
    };
  }
}));
import { pool } from "../../db/pool.js";
import paymentIntentRoutes from "./routes.js";
describe("Payment intent confirmation routes", () => {
  const app = Fastify();
  afterEach(() => {
    vi.clearAllMocks();
  });
  it("rejects an invalid payment intent ID", async () => {
    await app.register(paymentIntentRoutes);
    const response = await app.inject({
      method: "POST",
      url: "/not-a-valid-uuid/confirm",
      headers: {
        authorization: "Bearer yp_test_placeholder"
      },
      payload: {}
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Invalid payment intent ID"
    });
    expect(pool.connect).not.toHaveBeenCalled();
  });
  it("rejects a confirmation without an idempotency key", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/00000000-0000-4000-8000-000000000001/confirm",
      headers: {
        authorization: "Bearer yp_test_placeholder"
      },
      payload: {}
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "A valid Idempotency-Key header is required"
    });
    expect(pool.connect).not.toHaveBeenCalled();
  });
  afterEach(async () => {
    await app.close();
  });
});
