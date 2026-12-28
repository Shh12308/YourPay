
-- Separate idempotency records between test and live mode.
-- Existing records are classified as test.

ALTER TABLE idempotency_keys
ADD COLUMN mode TEXT NOT NULL DEFAULT 'test'
CHECK (mode IN ('test', 'live'));

ALTER TABLE idempotency_keys
DROP CONSTRAINT IF EXISTS idempotency_keys_merchant_id_idempotency_key_key;

ALTER TABLE idempotency_keys
ADD CONSTRAINT idempotency_keys_merchant_mode_key_unique
UNIQUE (merchant_id, mode, idempotency_key);
