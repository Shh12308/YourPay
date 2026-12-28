
export type PaymentIntentStatus =
  | "requires_payment_method"
  | "requires_confirmation"
  | "processing"
  | "requires_action"
  | "succeeded"
  | "cancelled"
  | "failed";

const allowedTransitions: Record<
  PaymentIntentStatus,
  readonly PaymentIntentStatus[]
> = {
  requires_payment_method: [
    "processing",
    "cancelled",
  ],

  requires_confirmation: [
    "processing",
    "cancelled",
  ],

  processing: [
    "requires_action",
    "succeeded",
    "failed",
  ],

  requires_action: [
    "processing",
    "failed",
    "cancelled",
  ],

  succeeded: [],
  cancelled: [],
  failed: [],
};

export function canTransitionPaymentIntent(
  from: PaymentIntentStatus,
  to: PaymentIntentStatus
): boolean {
  return allowedTransitions[from].includes(to);
}

export function assertPaymentIntentTransition(
  from: PaymentIntentStatus,
  to: PaymentIntentStatus
): void {
  if (!canTransitionPaymentIntent(from, to)) {
    throw new Error(
      `Invalid payment intent status transition: ${from} -> ${to}`
    );
  }
}
