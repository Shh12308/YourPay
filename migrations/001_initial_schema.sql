
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =========================================================
-- MERCHANTS
-- =========================================================

CREATE TABLE merchants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'suspended', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =========================================================
-- API KEYS
-- =========================================================

CREATE TABLE api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX api_keys_merchant_idx
  ON api_keys(merchant_id);

-- =========================================================
-- CUSTOMERS
-- =========================================================

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  email TEXT,
  name TEXT,
  external_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

CREATE UNIQUE INDEX customers_external_reference_idx
  ON customers(merchant_id, external_reference)
  WHERE external_reference IS NOT NULL;

-- =========================================================
-- PAYMENT INTENTS
-- =========================================================

CREATE TABLE payment_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  customer_id UUID,
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL
    CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'requires_payment_method'
    CHECK (status IN (
      'requires_payment_method',
      'requires_confirmation',
      'processing',
      'requires_action',
      'succeeded',
      'cancelled',
      'failed'
    )),
  description TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (customer_id, merchant_id)
    REFERENCES customers(id, merchant_id)
);

CREATE INDEX payment_intents_merchant_created_idx
  ON payment_intents(merchant_id, created_at DESC);

CREATE INDEX payment_intents_status_idx
  ON payment_intents(merchant_id, status);

-- =========================================================
-- PAYMENT ATTEMPTS
-- =========================================================

CREATE TABLE payment_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL,
  payment_intent_id UUID NOT NULL,
  provider TEXT,
  provider_reference TEXT,
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN (
      'created',
      'requires_action',
      'authorised',
      'captured',
      'failed',
      'cancelled'
    )),
  failure_code TEXT,
  failure_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (payment_intent_id, merchant_id)
    REFERENCES payment_intents(id, merchant_id),
  UNIQUE (id, merchant_id)
);

CREATE INDEX payment_attempts_intent_idx
  ON payment_attempts(merchant_id, payment_intent_id);

-- =========================================================
-- LEDGER ACCOUNTS
-- =========================================================

CREATE TABLE ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  name TEXT NOT NULL,
  account_type TEXT NOT NULL
    CHECK (account_type IN (
      'asset',
      'liability',
      'equity',
      'revenue',
      'expense'
    )),
  currency CHAR(3) NOT NULL
    CHECK (currency ~ '^[A-Z]{3}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id, currency)
);

-- =========================================================
-- LEDGER TRANSACTIONS
-- =========================================================

CREATE TABLE ledger_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  reference_type TEXT NOT NULL,
  reference_id UUID,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'posted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,
  UNIQUE (id, merchant_id)
);

CREATE INDEX ledger_transactions_merchant_idx
  ON ledger_transactions(merchant_id, created_at DESC);

-- =========================================================
-- LEDGER ENTRIES
-- =========================================================

CREATE TABLE ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL,
  transaction_id UUID NOT NULL,
  account_id UUID NOT NULL,
  currency CHAR(3) NOT NULL
    CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  FOREIGN KEY (transaction_id, merchant_id)
    REFERENCES ledger_transactions(id, merchant_id),

  FOREIGN KEY (account_id, merchant_id, currency)
    REFERENCES ledger_accounts(id, merchant_id, currency)
);

CREATE INDEX ledger_entries_transaction_idx
  ON ledger_entries(merchant_id, transaction_id);

CREATE INDEX ledger_entries_account_idx
  ON ledger_entries(merchant_id, account_id, created_at);

-- =========================================================
-- IDEMPOTENCY KEYS
-- =========================================================

CREATE TABLE idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  UNIQUE (merchant_id, idempotency_key)
);

-- =========================================================
-- LEDGER BALANCE VALIDATION
-- =========================================================

CREATE OR REPLACE FUNCTION validate_ledger_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'posted' THEN

    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION
        'Ledger transactions must be created as drafts before posting';

    ELSIF OLD.status <> 'posted' THEN

      IF (
        SELECT COUNT(*)
        FROM ledger_entries
        WHERE transaction_id = NEW.id
          AND merchant_id = NEW.merchant_id
      ) < 2 THEN
        RAISE EXCEPTION
          'A posted ledger transaction requires at least two entries';
      END IF;

      IF EXISTS (
        SELECT currency
        FROM ledger_entries
        WHERE transaction_id = NEW.id
          AND merchant_id = NEW.merchant_id
        GROUP BY currency
        HAVING SUM(amount_minor) <> 0
      ) THEN
        RAISE EXCEPTION
          'Ledger transaction is not balanced by currency';
      END IF;

      NEW.posted_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_transaction_posting_check
BEFORE UPDATE OF status ON ledger_transactions
FOR EACH ROW
WHEN (NEW.status = 'posted')
EXECUTE FUNCTION validate_ledger_transaction();

-- =========================================================
-- POSTED LEDGER TRANSACTIONS ARE IMMUTABLE
-- =========================================================

CREATE OR REPLACE FUNCTION protect_posted_ledger_entries()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_status TEXT;
  target_transaction_id UUID;
  target_merchant_id UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    target_transaction_id := NEW.transaction_id;
    target_merchant_id := NEW.merchant_id;

  ELSIF TG_OP = 'DELETE' THEN
    target_transaction_id := OLD.transaction_id;
    target_merchant_id := OLD.merchant_id;

  ELSE
    -- Ledger entries cannot be moved between transactions or merchants.
    IF NEW.transaction_id <> OLD.transaction_id
       OR NEW.merchant_id <> OLD.merchant_id THEN
      RAISE EXCEPTION
        'Ledger entries cannot be moved between transactions';
    END IF;

    target_transaction_id := OLD.transaction_id;
    target_merchant_id := OLD.merchant_id;
  END IF;

  SELECT status
  INTO current_status
  FROM ledger_transactions
  WHERE id = target_transaction_id
    AND merchant_id = target_merchant_id
  FOR UPDATE;

  IF current_status IS NULL THEN
    RAISE EXCEPTION 'Ledger transaction not found';
  END IF;

  IF current_status = 'posted' THEN
    RAISE EXCEPTION
      'Posted ledger entries are immutable';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_transaction_initial_posting_check
BEFORE INSERT ON ledger_transactions
FOR EACH ROW
WHEN (NEW.status = 'posted')
EXECUTE FUNCTION validate_ledger_transaction();

CREATE TRIGGER ledger_transaction_immutability
BEFORE UPDATE OR DELETE ON ledger_transactions
FOR EACH ROW
EXECUTE FUNCTION protect_posted_ledger_transaction();

-- =========================================================
-- POSTED LEDGER ENTRIES ARE IMMUTABLE
-- =========================================================

CREATE FUNCTION protect_posted_ledger_entries()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_status TEXT;
  target_transaction_id UUID;
  target_merchant_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_transaction_id := OLD.transaction_id;
    target_merchant_id := OLD.merchant_id;
  ELSE
    target_transaction_id := NEW.transaction_id;
    target_merchant_id := NEW.merchant_id;
  END IF;

  SELECT status
  INTO current_status
  FROM ledger_transactions
  WHERE id = target_transaction_id
    AND merchant_id = target_merchant_id
  FOR UPDATE;

  IF current_status = 'posted' THEN
    RAISE EXCEPTION
      'Posted ledger entries are immutable';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_entry_immutability
BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries
FOR EACH ROW
EXECUTE FUNCTION protect_posted_ledger_entries();

-- =========================================================
-- MIGRATION TRACKING
-- =========================================================

CREATE TABLE schema_migrations (
  id BIGSERIAL PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
