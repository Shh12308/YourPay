
export type PaymentMode = "test" | "live";

export type PaymentOutcome =
  | "succeeded"
  | "failed"
  | "requires_action";

export interface PaymentRequest {
  paymentIntentId: string;
  amount: number;
  currency: string;
  mode: PaymentMode;
  idempotencyKey: string;
}

export interface PaymentResult {
  provider: string;
  providerReference: string;
  outcome: PaymentOutcome;
  failureCode?: string;
  failureMessage?: string;
}

export interface PaymentProvider {
  readonly name: string;

  confirmPayment(
    request: PaymentRequest
  ): Promise<PaymentResult>;
}
