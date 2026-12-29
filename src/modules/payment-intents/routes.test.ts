
import { createHash } from "node:crypto";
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

  it("successfully confirms a payment using the test provider", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const paymentAttemptId =
      "00000000-0000-4000-8000-000000000002";

    const merchantId =
      "00000000-0000-4000-8000-000000000020";

    const firstClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    firstClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "requires_payment_method"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [{ id: "idempotency-record" }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [{ id: paymentAttemptId }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    const finalClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    finalClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect)
      .mockResolvedValueOnce(firstClient as never)
      .mockResolvedValueOnce(finalClient as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": "successful-payment-test-001"
      },
      payload: {}
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();

    expect(body.paymentIntent).toMatchObject({
      id: paymentIntentId,
      amount: 2500,
      currency: "GBP",
      status: "succeeded",
      livemode: false
    });

    expect(body.paymentAttempt).toMatchObject({
      id: paymentAttemptId,
      provider: "yourpay_test",
      status: "captured"
    });

    expect(firstClient.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      [merchantId, paymentIntentId, "yourpay_test"]
    );

    expect(finalClient.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE idempotency_keys"),
      expect.arrayContaining([
        200,
        expect.any(String),
        merchantId,
        "test",
        "successful-payment-test-001"
      ])
    );

    expect(firstClient.release).toHaveBeenCalledOnce();
    expect(finalClient.release).toHaveBeenCalledOnce();
  });

  it("records a declined test payment as failed", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const paymentAttemptId =
      "00000000-0000-4000-8000-000000000002";

    const merchantId =
      "00000000-0000-4000-8000-000000000020";

    const idempotencyKey = "failed-payment-test-001";

    const firstClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    firstClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "requires_payment_method"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [{ id: "idempotency-record" }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [{ id: paymentAttemptId }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    const finalClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    finalClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect)
      .mockResolvedValueOnce(firstClient as never)
      .mockResolvedValueOnce(finalClient as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": idempotencyKey
      },
      payload: {
        testOutcome: "failed"
      }
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();

    expect(body.paymentIntent).toMatchObject({
      id: paymentIntentId,
      status: "failed",
      livemode: false
    });

    expect(body.paymentAttempt).toMatchObject({
      id: paymentAttemptId,
      provider: "yourpay_test",
      status: "failed",
      failureCode: "test_payment_declined",
      failureMessage:
        "This payment was deliberately declined by the test provider."
    });

    expect(finalClient.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE payment_attempts"),
      [
        expect.any(String),
        "failed",
        "test_payment_declined",
        "This payment was deliberately declined by the test provider.",
        paymentAttemptId,
        merchantId
      ]
    );

    expect(finalClient.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE payment_intents"),
      ["failed", paymentIntentId, merchantId]
    );

    expect(firstClient.release).toHaveBeenCalledOnce();
    expect(finalClient.release).toHaveBeenCalledOnce();
  });

  it("returns the cached response for a repeated idempotency key", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const paymentAttemptId =
      "00000000-0000-4000-8000-000000000002";

    const idempotencyKey = "successful-payment-test-001";

    const requestHash = createHash("sha256")
      .update(JSON.stringify({
        paymentIntentId,
        testOutcome: "succeeded"
      }))
      .digest("hex");

    const cachedResponse = {
      paymentIntent: {
        id: paymentIntentId,
        amount: 2500,
        currency: "GBP",
        status: "succeeded",
        livemode: false
      },
      paymentAttempt: {
        id: paymentAttemptId,
        provider: "yourpay_test",
        providerReference: "yp_test_example",
        status: "captured",
        failureCode: null,
        failureMessage: null
      }
    };

    const client = {
      query: vi.fn(),
      release: vi.fn()
    };

    client.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "succeeded"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0
      } as never)
      .mockResolvedValueOnce({
        rows: [{
          request_hash: requestHash,
          response_status: 200,
          response_body: cachedResponse,
          payment_attempt_id: paymentAttemptId,
          attempt_status: "captured"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect).mockResolvedValueOnce(client as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": idempotencyKey
      },
      payload: {}
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(cachedResponse);
    expect(pool.connect).toHaveBeenCalledOnce();

    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      expect.anything()
    );

    expect(client.release).toHaveBeenCalledOnce();
  });

  it("rejects an idempotency key reused with different request details", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const client = {
      query: vi.fn(),
      release: vi.fn()
    };

    client.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "succeeded"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0
      } as never)
      .mockResolvedValueOnce({
        rows: [{
          request_hash: "a-different-request-hash",
          response_status: 200,
          response_body: {},
          payment_attempt_id:
            "00000000-0000-4000-8000-000000000002",
          attempt_status: "captured"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect).mockResolvedValueOnce(client as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": "successful-payment-test-001"
      },
      payload: {}
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: "Idempotency key was already used with different request details"
    });

    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      expect.anything()
    );

    expect(client.release).toHaveBeenCalledOnce();
  });

  it("recovers an unfinished payment using the original payment attempt", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const paymentAttemptId =
      "00000000-0000-4000-8000-000000000002";

    const merchantId =
      "00000000-0000-4000-8000-000000000020";

    const idempotencyKey = "payment-recovery-test-001";

    const requestHash = createHash("sha256")
      .update(JSON.stringify({
        paymentIntentId,
        testOutcome: "succeeded"
      }))
      .digest("hex");

    const firstClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    firstClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "processing"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0
      } as never)
      .mockResolvedValueOnce({
        rows: [{
          request_hash: requestHash,
          response_status: null,
          response_body: null,
          payment_attempt_id: paymentAttemptId,
          attempt_status: "created"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    const finalClient = {
      query: vi.fn(),
      release: vi.fn()
    };

    finalClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect)
      .mockResolvedValueOnce(firstClient as never)
      .mockResolvedValueOnce(finalClient as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": idempotencyKey
      },
      payload: {}
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();

    expect(body.paymentIntent).toMatchObject({
      id: paymentIntentId,
      amount: 2500,
      currency: "GBP",
      status: "succeeded",
      livemode: false
    });

    expect(body.paymentAttempt).toMatchObject({
      id: paymentAttemptId,
      provider: "yourpay_test",
      status: "captured"
    });

    expect(firstClient.query).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      expect.anything()
    );

    expect(finalClient.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE idempotency_keys"),
      expect.arrayContaining([
        200,
        expect.any(String),
        merchantId,
        "test",
        idempotencyKey
      ])
    );

    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(firstClient.release).toHaveBeenCalledOnce();
    expect(finalClient.release).toHaveBeenCalledOnce();
  });

  it("does not automatically recover an already completed payment attempt", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const paymentAttemptId =
      "00000000-0000-4000-8000-000000000002";

    const idempotencyKey = "completed-payment-recovery-test-001";

    const requestHash = createHash("sha256")
      .update(JSON.stringify({
        paymentIntentId,
        testOutcome: "succeeded"
      }))
      .digest("hex");

    const client = {
      query: vi.fn(),
      release: vi.fn()
    };

    client.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "processing"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0
      } as never)
      .mockResolvedValueOnce({
        rows: [{
          request_hash: requestHash,
          response_status: null,
          response_body: null,
          payment_attempt_id: paymentAttemptId,
          attempt_status: "captured"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect).mockResolvedValueOnce(client as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": idempotencyKey
      },
      payload: {}
    });

    expect(response.statusCode).toBe(409);

    expect(response.json()).toEqual({
      error: "This payment attempt cannot be safely recovered automatically"
    });

    expect(pool.connect).toHaveBeenCalledOnce();

    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      expect.anything()
    );

    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE payment_attempts"),
      expect.anything()
    );

    expect(client.release).toHaveBeenCalledOnce();
  });

  it("rejects confirmation of an already succeeded payment", async () => {
    const app = await createApp();

    const paymentIntentId =
      "00000000-0000-4000-8000-000000000001";

    const client = {
      query: vi.fn(),
      release: vi.fn()
    };

    client.query
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: paymentIntentId,
          amount: "2500",
          currency: "GBP",
          status: "succeeded"
        }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({
        rows: [{ id: "new-idempotency-record" }],
        rowCount: 1
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: null } as never);

    vi.mocked(pool.connect).mockResolvedValueOnce(client as never);

    const response = await app.inject({
      method: "POST",
      url: `/${paymentIntentId}/confirm`,
      headers: {
        "idempotency-key": "new-key-for-completed-payment"
      },
      payload: {}
    });

    expect(response.statusCode).toBe(409);

    expect(response.json()).toEqual({
      error: "Payment intent cannot be confirmed in its current state"
    });

    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO payment_attempts"),
      expect.anything()
    );

    expect(client.release).toHaveBeenCalledOnce();
  });
});
