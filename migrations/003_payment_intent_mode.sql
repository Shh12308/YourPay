-- Separate test and live payment intents.
-- Existing payment intents are classified as test.

ALTER TABLE payment_intents
ADD COLUMN mode TEXT NOT NULL DEFAULT 'test'
CHECK (mode IN ('test', 'live'));

CREATE INDEX payment_intents_merchant_mode_created_idx
ON payment_intents (merchant_id, mode, created_at DESC);

CREATE INDEX payment_intents_merchant_mode_status_idx
ON payment_intents (merchant_id, mode, status);
