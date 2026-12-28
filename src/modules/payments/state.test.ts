
import { describe, expect, it } from "vitest";

import {
  assertPaymentIntentTransition,
  canTransitionPaymentIntent,
} from "./state.js";

describe("payment intent state transitions", () => {
  it("allows a payment to enter processing", () => {
    expect(
      canTransitionPaymentIntent(
        "requires_payment_method",
        "processing"
      )
    ).toBe(true);
  });

  it("allows processing payments to succeed", () => {
    expect(
      canTransitionPaymentIntent(
        "processing",
        "succeeded"
      )
    ).toBe(true);
  });

  it("allows processing payments to require action", () => {
    expect(
      canTransitionPaymentIntent(
        "processing",
        "requires_action"
      )
    ).toBe(true);
  });

  it("allows payments requiring action to resume processing", () => {
    expect(
      canTransitionPaymentIntent(
        "requires_action",
        "processing"
      )
    ).toBe(true);
  });

  it("allows payments to be cancelled before completion", () => {
    expect(
      canTransitionPaymentIntent(
        "requires_confirmation",
        "cancelled"
      )
    ).toBe(true);
  });

  it("rejects a successful payment changing back to processing", () => {
    expect(
      canTransitionPaymentIntent(
        "succeeded",
        "processing"
      )
    ).toBe(false);
  });

  it("rejects a failed payment becoming successful", () => {
    expect(
      canTransitionPaymentIntent(
        "failed",
        "succeeded"
      )
    ).toBe(false);
  });

  it("rejects a cancelled payment becoming successful", () => {
    expect(
      canTransitionPaymentIntent(
        "cancelled",
        "succeeded"
      )
    ).toBe(false);
  });

  it("throws an error for an invalid transition", () => {
    expect(() =>
      assertPaymentIntentTransition(
        "succeeded",
        "processing"
      )
    ).toThrow(
      "Invalid payment intent status transition: succeeded -> processing"
    );
  });
});
