-- Preserve references to the original YourPay records.
ALTER TABLE merchants
  ADD COLUMN legacy_id TEXT;

CREATE UNIQUE INDEX merchants_legacy_id_uidx
  ON merchants (legacy_id)
  WHERE legacy_id IS NOT NULL;

ALTER TABLE api_keys
  ADD COLUMN hash_algorithm TEXT NOT NULL DEFAULT 'hmac_sha256'
    CHECK (hash_algorithm IN ('hmac_sha256', 'sha256_legacy'));

ALTER TABLE api_keys
  ADD COLUMN legacy_id TEXT;

CREATE UNIQUE INDEX api_keys_legacy_id_uidx
  ON api_keys (legacy_id)
  WHERE legacy_id IS NOT NULL;

-- Import the original merchant with a temporary placeholder email.
INSERT INTO merchants (name, email, status, created_at, legacy_id)
SELECT
  lm.name,
  'migration+' || lm.id || '@yourpay.invalid',
  'pending',
  lm.created_at,
  lm.id
FROM legacy_merchants lm
ON CONFLICT (legacy_id) WHERE legacy_id IS NOT NULL
DO NOTHING;

-- Import original test API keys without changing their stored hashes.
INSERT INTO api_keys (
  merchant_id,
  name,
  key_prefix,
  key_hash,
  mode,
  revoked_at,
  created_at,
  hash_algorithm,
  legacy_id
)
SELECT
  m.id,
  'Imported legacy test key',
  lak.key_prefix,
  lak.key_hash,
  'test',
  lak.revoked_at,
  lak.created_at,
  'sha256_legacy',
  lak.id
FROM legacy_api_keys lak
JOIN merchants m
  ON m.legacy_id = lak.merchant_id
ON CONFLICT (legacy_id) WHERE legacy_id IS NOT NULL
DO NOTHING;

-- Stop the migration if any original API keys could not be imported.
DO $$
BEGIN
  IF (
    SELECT COUNT(*)
    FROM legacy_api_keys lak
    LEFT JOIN api_keys ak ON ak.legacy_id = lak.id
    WHERE ak.id IS NULL
  ) > 0 THEN
    RAISE EXCEPTION 'Not all legacy API keys were imported';
  END IF;
END;
$$;
