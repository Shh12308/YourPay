-- =========================================================
-- MERCHANT USERS
-- =========================================================

CREATE TABLE merchant_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL
    REFERENCES merchants(id) ON DELETE CASCADE,
  email TEXT NOT NULL
    CHECK (length(trim(email)) > 0),
  password_hash TEXT NOT NULL
    CHECK (length(password_hash) > 0),
  role TEXT NOT NULL DEFAULT 'owner'
    CHECK (role IN ('owner', 'admin', 'developer', 'analyst', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

-- A user email identifies one login across the platform.
-- The application should trim and lowercase emails before storing them.
CREATE UNIQUE INDEX merchant_users_email_lower_uidx
  ON merchant_users (lower(email));

CREATE INDEX merchant_users_merchant_status_idx
  ON merchant_users (merchant_id, status);

-- =========================================================
-- API KEY ENVIRONMENTS AND OWNERSHIP
-- =========================================================

ALTER TABLE api_keys
  ADD COLUMN mode TEXT NOT NULL DEFAULT 'test'
    CHECK (mode IN ('test', 'live'));

ALTER TABLE api_keys
  ADD COLUMN created_by_user_id UUID
    REFERENCES merchant_users(id) ON DELETE SET NULL;

CREATE INDEX api_keys_merchant_mode_created_idx
  ON api_keys (merchant_id, mode, created_at DESC);

-- Keep the existing key_hash unique constraint. The application must
-- generate high-entropy secret keys, store only a one-way hash, and
-- display the plaintext key only once at creation time.
