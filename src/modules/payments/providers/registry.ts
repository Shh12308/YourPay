import type {
  PaymentProvider,
  PaymentOutcome,
} from "./types.js";

import { TestPaymentProvider } from "./test-provider.js";

export function getPaymentProvider(
  mode: "test" | "live",
  testOutcome: PaymentOutcome = "succeeded"
): PaymentProvider {
  if (mode === "test") {
    return new TestPaymentProvider(testOutcome);
  }

  throw new Error(
    "Live payment processing is not configured."
  );
}
