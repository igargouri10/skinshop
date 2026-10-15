-- Runtime vertical slice. The draft 001 schema remains the future commerce model.
-- Only strongly typed, validated non-financial management DTOs enter these documents.
CREATE TABLE IF NOT EXISTS shop_admin_users (
  id text PRIMARY KEY, version integer NOT NULL CHECK(version > 0),
  data jsonb NOT NULL CHECK(jsonb_typeof(data) = 'object'),
  password_hash text NULL, auth_version integer NOT NULL DEFAULT 1,
  archived_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_admin_users_email ON shop_admin_users(lower(data->>'email'));
CREATE TABLE IF NOT EXISTS shop_admin_products (
  id text PRIMARY KEY, version integer NOT NULL CHECK(version > 0),
  data jsonb NOT NULL CHECK(jsonb_typeof(data) = 'object'),
  archived_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shop_admin_orders (
  id text PRIMARY KEY, version integer NOT NULL CHECK(version > 0),
  data jsonb NOT NULL CHECK(jsonb_typeof(data) = 'object'),
  archived_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shop_admin_reviews (
  id text PRIMARY KEY, version integer NOT NULL CHECK(version > 0),
  data jsonb NOT NULL CHECK(jsonb_typeof(data) = 'object'),
  archived_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_admin_review_purchase ON shop_admin_reviews((data->>'orderId'),(data->>'productId'));
CREATE TABLE IF NOT EXISTS shop_admin_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id text NOT NULL,
  entity_type text NOT NULL, entity_id text NOT NULL, action text NOT NULL,
  version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_admin_audit_created ON shop_admin_audit(created_at DESC);
-- Anonymous checkout ownership and idempotency are committed with the order. Raw
-- cookie capabilities and request contact JSON are not duplicated in this table.
CREATE TABLE IF NOT EXISTS shop_guest_checkouts (
  guest_owner_hash text NOT NULL CHECK(guest_owner_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key uuid NOT NULL, request_fingerprint text NOT NULL CHECK(request_fingerprint ~ '^[0-9a-f]{64}$'),
  order_id text NOT NULL UNIQUE REFERENCES shop_admin_orders(id),
  receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt) = 'object'),
  language text NOT NULL CHECK(language IN ('fr','ar','en')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(guest_owner_hash,idempotency_key)
);
ALTER TABLE shop_guest_checkouts ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'fr' CHECK(language IN ('fr','ar','en'));
ALTER TABLE shop_guest_checkouts ADD COLUMN IF NOT EXISTS customer_id text NULL REFERENCES shop_admin_users(id);
-- Crash/reload recovery stores only an attempt key. An atomic closure ensures
-- an unresolved late request cannot create an order after recovery says closed.
CREATE TABLE IF NOT EXISTS shop_guest_checkout_closures (
  guest_owner_hash text NOT NULL CHECK(guest_owner_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(guest_owner_hash,idempotency_key)
);
ALTER TABLE shop_guest_checkout_closures ADD COLUMN IF NOT EXISTS customer_id text NULL REFERENCES shop_admin_users(id);
-- Accepted account purchases have an immutable earning basis and optional redemption.
-- These rows are created only by checkout or validated staff order creation. There
-- is no wallet-edit API, and balances are computed from append-only ledger events.
CREATE TABLE IF NOT EXISTS shop_loyalty_orders (
  order_id text PRIMARY KEY REFERENCES shop_admin_orders(id),
  customer_id text NOT NULL REFERENCES shop_admin_users(id),
  net_merchandise_millimes bigint NOT NULL CHECK(net_merchandise_millimes >= 10000),
  redeemed_points integer NOT NULL CHECK(redeemed_points IN (0,100)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shop_loyalty_ledger (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES shop_admin_users(id),
  order_id text NOT NULL REFERENCES shop_loyalty_orders(order_id),
  kind text NOT NULL CHECK(kind IN ('earned','redeemed','redemption_restored')),
  points bigint NOT NULL CHECK(points <> 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(order_id,kind),
  CHECK((kind='redeemed' AND points=-100) OR (kind='redemption_restored' AND points=100) OR (kind='earned' AND points>0))
);
CREATE INDEX IF NOT EXISTS shop_loyalty_ledger_customer ON shop_loyalty_ledger(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS shop_account_orders_customer ON shop_admin_orders((data->>'customerId')) WHERE data->>'customerId' IS NOT NULL;
-- Non-login customer contacts, purchase snapshots, and verified reviews are retained
-- on archive. Audit rows intentionally exclude contact details and passwords.
-- Only random token hashes are retained here. Email links are encrypted in the
-- durable server-only outbox; they are never returned by an HTTP endpoint.
CREATE TABLE IF NOT EXISTS shop_account_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES shop_admin_users(id),
  purpose text NOT NULL CHECK(purpose IN ('verify_email','reset_password')),
  token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[0-9a-f]{64}$'),
  email_snapshot text NOT NULL,
  auth_version integer NOT NULL,
  language text NOT NULL CHECK(language IN ('fr','ar','en')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS shop_account_tokens_resend ON shop_account_tokens(user_id,purpose,created_at DESC);
CREATE TABLE IF NOT EXISTS shop_account_mail_outbox (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES shop_admin_users(id),
  token_id text NULL REFERENCES shop_account_tokens(id),
  protected_payload text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','delivered','discarded','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz NULL
);
CREATE INDEX IF NOT EXISTS shop_account_mail_pending ON shop_account_mail_outbox(next_attempt_at) WHERE state='pending';
-- Immutable accepted item snapshots and additive operational sourcing/refund records.
-- Confirmed policy: accepted shipping is retained on partial cancellation;
-- sourcing is flagged after 48 calendar hours, with no automatic cancellation.
CREATE TABLE IF NOT EXISTS shop_order_fulfillment (
  order_id text PRIMARY KEY REFERENCES shop_admin_orders(id),
  accepted_at timestamptz NOT NULL,
  source_deadline timestamptz NOT NULL,
  decision_state text NOT NULL DEFAULT 'not_required' CHECK(decision_state IN ('not_required','pending','accepted','cancelled')),
  policy_version text NOT NULL DEFAULT 'local_partial_v1',
  CHECK(source_deadline > accepted_at)
);
CREATE TABLE IF NOT EXISTS shop_order_fulfillment_lines (
  order_id text NOT NULL REFERENCES shop_order_fulfillment(order_id),
  product_id text NOT NULL,
  ordinal integer NOT NULL CHECK(ordinal >= 0),
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 100),
  unit_price_millimes bigint NOT NULL CHECK(unit_price_millimes >= 0),
  discount_millimes bigint NOT NULL CHECK(discount_millimes >= 0),
  source_state text NOT NULL DEFAULT 'searching' CHECK(source_state IN ('searching','secured','unavailable')),
  secured_quantity integer NOT NULL DEFAULT 0 CHECK(secured_quantity >= 0),
  cancelled_quantity integer NOT NULL DEFAULT 0 CHECK(cancelled_quantity >= 0),
  exact_item_verified boolean NOT NULL DEFAULT false,
  supplier_reference text NULL,
  PRIMARY KEY(order_id,product_id), UNIQUE(order_id,ordinal),
  CHECK(discount_millimes <= unit_price_millimes * quantity),
  CHECK(secured_quantity <= quantity - cancelled_quantity),
  CHECK(cancelled_quantity <= quantity)
);
CREATE TABLE IF NOT EXISTS shop_order_operations (
  order_id text NOT NULL REFERENCES shop_order_fulfillment(order_id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
  operation text NOT NULL CHECK(operation IN ('cancel','refund','confirm_refund','decision')),
  actor_scope text NOT NULL DEFAULT 'admin',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(order_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS shop_order_operation_closures (
  order_id text NOT NULL REFERENCES shop_order_fulfillment(order_id),
  idempotency_key uuid NOT NULL,
  actor_scope text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(order_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS shop_order_refunds (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES shop_order_fulfillment(order_id),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','completed')),
  net_merchandise_millimes bigint NOT NULL CHECK(net_merchandise_millimes >= 0),
  shipping_millimes bigint NOT NULL CHECK(shipping_millimes >= 0),
  total_millimes bigint NOT NULL CHECK(total_millimes > 0 AND total_millimes = net_merchandise_millimes + shipping_millimes),
  reason text NOT NULL,
  external_reference text NULL,
  created_at timestamptz NOT NULL DEFAULT now(), confirmed_at timestamptz NULL,
  CHECK((state='pending' AND confirmed_at IS NULL AND external_reference IS NULL) OR (state='completed' AND confirmed_at IS NOT NULL AND external_reference IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS shop_order_refund_lines (
  refund_id text NOT NULL REFERENCES shop_order_refunds(id),
  order_id text NOT NULL,
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 100),
  net_millimes bigint NOT NULL CHECK(net_millimes >= 0),
  PRIMARY KEY(refund_id,product_id),
  FOREIGN KEY(order_id,product_id) REFERENCES shop_order_fulfillment_lines(order_id,product_id)
);
CREATE TABLE IF NOT EXISTS shop_loyalty_refund_adjustments (
  id text PRIMARY KEY,
  refund_id text NOT NULL UNIQUE REFERENCES shop_order_refunds(id),
  customer_id text NOT NULL REFERENCES shop_admin_users(id),
  order_id text NOT NULL REFERENCES shop_loyalty_orders(order_id),
  points bigint NOT NULL CHECK(points < 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_order_refunds_order ON shop_order_refunds(order_id,created_at);
CREATE INDEX IF NOT EXISTS shop_loyalty_refund_customer ON shop_loyalty_refund_adjustments(customer_id,created_at DESC);
