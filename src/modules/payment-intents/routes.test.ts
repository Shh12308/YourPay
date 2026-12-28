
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
  const apps: ReturnType<typeof Fastify>[] = [];

  async function createApp() {
    const app = Fastify();

    await app.register(paymentIntentRoutes);
    apps.push(app);

    return app;
  }

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    apps.length = 0;

    vi.clearAllMocks();
  });

  it("rejects an invalid payment intent ID", async () => {
    const app = await createApp();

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
    const app = await createApp();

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

  it("rejects an idempotency key containing spaces", async () => {
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/00000000-0000-4000-8000-000000000001/confirm",
      headers: {
        "idempotency-key": "invalid key"
      },
      payload: {}
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "A valid Idempotency-Key header is required"
    });

    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("rejects an unsupported test outcome", async () => {
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/00000000-0000-4000-8000-000000000001/confirm",
      headers: {
        "idempotency-key": "test_key_123"
      },
      payload: {
        testOutcome: "unknown"
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Invalid confirmation details"
    });

    expect(pool.connect).not.toHaveBeenCalled();
  });
});
