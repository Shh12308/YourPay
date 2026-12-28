
import type { PaymentProvider } from "./types.js";
import { TestPaymentProvider } from "./test-provider.js";

const testProvider = new TestPaymentProvider();

export function getPaymentProvider(
  mode: "test" | "live"
): PaymentProvider {
  if (mode === "test") {
    return testProvider;
  }

  throw new Error(
    "Live payment processing is not configured."
  );
}
