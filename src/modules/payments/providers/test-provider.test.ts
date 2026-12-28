import { describe, expect, it } from "vitest";

import { TestPaymentProvider } from "./test-provider.js";
import { getPaymentProvider } from "./registry.js";
import type { PaymentRequest } from "./types.js";

const request: PaymentRequest = {
  paymentIntentId: "00000000-0000-4000-8000-000000000001",
  amount: 2500,
  currency: "GBP",
  mode: "test",
  idempotencyKey: "test-payment-001"
};

describe("YourPay Test Payment Provider", () => {
  it("simulates a successful payment", async () => {
  const provider = new TestPaymentProvider();
  const result = await provider.confirmPayment(request);
  const retry = await provider.confirmPayment(request);

  expect(result.provider).toBe("yourpay_test");
  expect(result.outcome).toBe("succeeded");
  expect(result.providerReference).toMatch(/^yp_test_/);
  expect(retry.providerReference).toBe(result.providerReference);
});

  it("simulates a failed payment", async () => {
    const provider = new TestPaymentProvider("failed");
    const result = await provider.confirmPayment(request);

    expect(result.outcome).toBe("failed");
    expect(result.failureCode).toBe("test_payment_declined");
  });

  it("simulates a payment requiring customer action", async () => {
    const provider = new TestPaymentProvider("requires_action");
    const result = await provider.confirmPayment(request);

    expect(result.outcome).toBe("requires_action");
  });

  it("rejects live-mode requests", async () => {
    const provider = new TestPaymentProvider();

    await expect(
      provider.confirmPayment({
        ...request,
        mode: "live"
      })
    ).rejects.toThrow(
      "The YourPay test provider cannot process live payments."
    );
  });

  it("rejects invalid payment amounts", async () => {
    const provider = new TestPaymentProvider();

    await expect(
      provider.confirmPayment({
        ...request,
        amount: 0
      })
    ).rejects.toThrow("Invalid payment amount.");
  });

  it("rejects invalid currencies", async () => {
    const provider = new TestPaymentProvider();

    await expect(
      provider.confirmPayment({
        ...request,
        currency: "GB"
      })
    ).rejects.toThrow("Invalid payment currency.");
  });

  it("rejects missing idempotency keys", async () => {
    const provider = new TestPaymentProvider();

    await expect(
      provider.confirmPayment({
        ...request,
        idempotencyKey: " "
      })
    ).rejects.toThrow("An idempotency key is required.");
  });

  it("does not configure a live provider", () => {
    expect(() => getPaymentProvider("live")).toThrow(
      "Live payment processing is not configured."
    );
  });
});
