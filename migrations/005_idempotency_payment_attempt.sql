-- Link an idempotency record to the payment attempt it created.
-- This gives YourPay a durable reference for recovery.

ALTER TABLE idempotency_keys
ADD COLUMN payment_attempt_id UUID;

ALTER TABLE idempotency_keys
ADD CONSTRAINT idempotency_keys_payment_attempt_fk
FOREIGN KEY (payment_attempt_id, merchant_id)
REFERENCES payment_attempts(id, merchant_id);

CREATE INDEX idempotency_keys_payment_attempt_idx
ON idempotency_keys(payment_attempt_id)
WHERE payment_attempt_id IS NOT NULL;
