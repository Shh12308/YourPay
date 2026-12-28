
import { createHash } from "node:crypto";

import type {
  PaymentProvider,
  PaymentRequest,
  PaymentResult,
  PaymentOutcome,
} from "./types.js";

export class TestPaymentProvider implements PaymentProvider {
  readonly name = "yourpay_test";

  constructor(
    private readonly outcome: PaymentOutcome = "succeeded"
  ) {}

  async confirmPayment(
    request: PaymentRequest
  ): Promise<PaymentResult> {
    if (request.mode !== "test") {
      throw new Error(
        "The YourPay test provider cannot process live payments."
      );
    }

    if (
      !Number.isSafeInteger(request.amount) ||
      request.amount <= 0
    ) {
      throw new Error("Invalid payment amount.");
    }

    if (!/^[A-Z]{3}$/.test(request.currency)) {
      throw new Error("Invalid payment currency.");
    }

    if (!request.idempotencyKey.trim()) {
      throw new Error("An idempotency key is required.");
    }

    const referenceHash = createHash("sha256")
      .update(request.idempotencyKey)
      .digest("hex")
      .slice(0, 24);

    const result: PaymentResult = {
      provider: this.name,
      providerReference: `yp_test_${referenceHash}`,
      outcome: this.outcome,
    };

    if (this.outcome === "failed") {
      result.failureCode = "test_payment_declined";
      result.failureMessage =
        "This payment was deliberately declined by the test provider.";
    }

    return result;
  }
}
