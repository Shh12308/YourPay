
-- YourPay webhook infrastructure

CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    merchant_id UUID NOT NULL
        REFERENCES merchants(id) ON DELETE CASCADE,

    created_by_user_id UUID
        REFERENCES merchant_users(id) ON DELETE SET NULL,

    name TEXT NOT NULL,
    url TEXT NOT NULL,

    events TEXT[] NOT NULL,

    -- Encrypted signing secret. The application must encrypt
    -- and decrypt this value using a server-side encryption key.
    signing_secret_encrypted TEXT NOT NULL,

    enabled BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_merchant
    ON webhook_endpoints (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_enabled
    ON webhook_endpoints (enabled);


CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    endpoint_id UUID NOT NULL
        REFERENCES webhook_endpoints(id) ON DELETE CASCADE,

    merchant_id UUID NOT NULL
        REFERENCES merchants(id) ON DELETE CASCADE,

    event_type TEXT NOT NULL,

    event_id UUID NOT NULL,

    payload JSONB NOT NULL,

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'delivered', 'failed')),

    attempts INTEGER NOT NULL DEFAULT 0,

    next_attempt_at TIMESTAMPTZ,

    last_attempt_at TIMESTAMPTZ,

    response_status INTEGER,

    response_body TEXT,

    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    delivered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint
    ON webhook_deliveries (endpoint_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_merchant
    ON webhook_deliveries (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending
    ON webhook_deliveries (next_attempt_at)
    WHERE status = 'pending';
