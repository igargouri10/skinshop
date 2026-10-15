-- DRAFT relational design for PostgreSQL 16+; NOT a production migration.
-- Run only in a disposable, empty database during schema review.
-- No application is wired to this file. See docs/04-data-model.md for
-- transactional invariants, retention, security, and unresolved policies.
-- Amounts are integer millimes: 1 TND = 1000 millimes. No PAN/CVV columns.

BEGIN;

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL CHECK (length(btrim(email)) BETWEEN 3 AND 320),
    email_normalized text GENERATED ALWAYS AS (lower(btrim(email))) STORED,
    auth_subject text NOT NULL UNIQUE,
    role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
    email_verified_at timestamptz,
    disabled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_email_normalized_unique UNIQUE (email_normalized)
);
-- ASP.NET Core Identity or an identity provider owns credential storage.
-- auth_subject is its stable account identifier, never a session/access token.

CREATE TABLE brands (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    slug text NOT NULL UNIQUE CHECK (length(btrim(slug)) > 0)
);

CREATE TABLE categories (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id uuid REFERENCES categories(id),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    slug text NOT NULL UNIQUE CHECK (length(btrim(slug)) > 0),
    CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX categories_parent_idx ON categories(parent_id);

CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    brand_id uuid NOT NULL REFERENCES brands(id),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    slug text NOT NULL UNIQUE CHECK (length(btrim(slug)) > 0),
    manufacturer_name text,
    description text NOT NULL DEFAULT '',
    care_area text NOT NULL CHECK (care_area IN
        ('skin', 'hair', 'face', 'body', 'oral', 'cosmetics', 'other')),
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_brand_idx ON products(brand_id);
CREATE INDEX products_care_area_idx ON products(care_area) WHERE archived_at IS NULL;

CREATE TABLE product_categories (
    product_id uuid NOT NULL REFERENCES products(id),
    category_id uuid NOT NULL REFERENCES categories(id),
    PRIMARY KEY (product_id, category_id)
);
CREATE INDEX product_categories_category_idx ON product_categories(category_id, product_id);

CREATE TABLE product_variants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id uuid NOT NULL REFERENCES products(id),
    sku text NOT NULL UNIQUE CHECK (length(btrim(sku)) > 0),
    gtin text UNIQUE,
    variant_name text NOT NULL CHECK (length(btrim(variant_name)) > 0),
    attributes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes) = 'object'),
    price_millimes bigint NOT NULL CHECK (price_millimes >= 0),
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    sourcing_status text NOT NULL DEFAULT 'unavailable' CHECK (sourcing_status IN
        ('available_to_source', 'backorder', 'unavailable')),
    lead_days_min integer NOT NULL DEFAULT 0 CHECK (lead_days_min >= 0),
    lead_days_max integer NOT NULL DEFAULT 0 CHECK (lead_days_max >= lead_days_min),
    published boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT product_variants_id_product_unique UNIQUE (id, product_id)
);
CREATE INDEX product_variants_product_idx ON product_variants(product_id);

CREATE TABLE suppliers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    contact_email text,
    contact_phone text,
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE supplier_offers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    supplier_id uuid NOT NULL REFERENCES suppliers(id),
    product_variant_id uuid NOT NULL REFERENCES product_variants(id),
    supplier_sku text NOT NULL CHECK (length(btrim(supplier_sku)) > 0),
    source_url text,
    purchase_price_millimes bigint CHECK (purchase_price_millimes >= 0),
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    reported_available_quantity integer CHECK (reported_available_quantity >= 0),
    lead_days_min integer NOT NULL DEFAULT 0 CHECK (lead_days_min >= 0),
    lead_days_max integer NOT NULL DEFAULT 0 CHECK (lead_days_max >= lead_days_min),
    last_verified_at timestamptz,
    active boolean NOT NULL DEFAULT true,
    CONSTRAINT supplier_offers_supplier_sku_unique UNIQUE (supplier_id, supplier_sku),
    CONSTRAINT supplier_offers_id_variant_unique UNIQUE (id, product_variant_id)
);
CREATE INDEX supplier_offers_variant_idx ON supplier_offers(product_variant_id) WHERE active;

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    customer_id uuid REFERENCES users(id), -- NULL is a guest; email is never used to link accounts.
    guest_access_token_hash text,
    customer_first_name text NOT NULL CHECK (length(btrim(customer_first_name)) > 0),
    customer_last_name text NOT NULL CHECK (length(btrim(customer_last_name)) > 0),
    customer_phone text NOT NULL CHECK (length(btrim(customer_phone)) > 0),
    customer_email text NOT NULL CHECK (length(btrim(customer_email)) BETWEEN 3 AND 320),
    delivery_address_line1 text NOT NULL CHECK (length(btrim(delivery_address_line1)) > 0),
    delivery_address_line2 text,
    delivery_city text NOT NULL CHECK (length(btrim(delivery_city)) > 0),
    delivery_region text,
    delivery_postal_code text NOT NULL CHECK (length(btrim(delivery_postal_code)) > 0),
    delivery_country_code text NOT NULL DEFAULT 'TN' CHECK (delivery_country_code = 'TN'),
    subtotal_millimes bigint NOT NULL CHECK (subtotal_millimes >= 10000),
    discount_millimes bigint NOT NULL DEFAULT 0 CHECK (discount_millimes >= 0),
    shipping_fee_millimes bigint NOT NULL DEFAULT 8000 CHECK (shipping_fee_millimes IN (0, 8000)),
    total_millimes bigint GENERATED ALWAYS AS
        (subtotal_millimes - discount_millimes + shipping_fee_millimes) STORED,
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    payment_method text NOT NULL CHECK (payment_method IN ('hosted_online', 'cash_on_delivery')),
    payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN
        ('unpaid', 'pending', 'authorized', 'paid', 'partially_refunded', 'refunded', 'failed', 'cancelled')),
    fulfillment_status text NOT NULL DEFAULT 'confirmed' CHECK (fulfillment_status IN
        ('confirmed', 'sourcing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled')),
    delivery_confirmed_at timestamptz,
    delivered_at timestamptz,
    cancelled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT orders_discount_check CHECK
        (discount_millimes = 0 OR discount_millimes = round(subtotal_millimes::numeric / 10)::bigint),
    CONSTRAINT orders_minimum_after_discount_check CHECK
        (subtotal_millimes - discount_millimes >= 10000),
    CONSTRAINT orders_shipping_policy_check CHECK
        (shipping_fee_millimes = CASE WHEN subtotal_millimes - discount_millimes >= 100000
            THEN 0 ELSE 8000 END),
    CHECK (total_millimes >= 0),
    CHECK (fulfillment_status <> 'delivered' OR delivered_at IS NOT NULL),
    CHECK (fulfillment_status <> 'cancelled' OR cancelled_at IS NOT NULL),
    CONSTRAINT orders_id_customer_unique UNIQUE (id, customer_id)
);
-- Phase-one discount is one optional 100-point reward: nearest millime, ties away from zero.
-- Orders are placed orders, not draft carts; the confirmed minimum is AFTER discount and excludes shipping.
-- Shipping is separate: 8 TND once per order, free from 100 TND. The after-discount threshold
-- basis is provisional pending confirmation. Accepted totals stay immutable after item refunds;
-- refunds/line cancellation require separate records, not recalculation of these snapshots.
CREATE INDEX orders_customer_created_idx ON orders(customer_id, created_at DESC);
CREATE INDEX orders_fulfillment_created_idx ON orders(fulfillment_status, created_at);
CREATE INDEX orders_payment_status_idx ON orders(payment_status);
CREATE UNIQUE INDEX orders_guest_token_idx ON orders(guest_access_token_hash)
    WHERE guest_access_token_hash IS NOT NULL;

CREATE TABLE order_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    product_id uuid NOT NULL,
    product_variant_id uuid NOT NULL,
    sku_snapshot text NOT NULL,
    gtin_snapshot text,
    product_name_snapshot text NOT NULL,
    brand_name_snapshot text NOT NULL,
    manufacturer_name_snapshot text,
    variant_name_snapshot text NOT NULL,
    category_names_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(category_names_snapshot) = 'array'),
    variant_attributes_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(variant_attributes_snapshot) = 'object'),
    sourcing_status_snapshot text NOT NULL CHECK (sourcing_status_snapshot IN
        ('available_to_source', 'backorder')),
    lead_days_min_snapshot integer NOT NULL CHECK (lead_days_min_snapshot >= 0),
    lead_days_max_snapshot integer NOT NULL CHECK (lead_days_max_snapshot >= lead_days_min_snapshot),
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
    unit_price_millimes bigint NOT NULL CHECK (unit_price_millimes >= 0),
    discount_millimes bigint NOT NULL DEFAULT 0 CHECK (discount_millimes >= 0),
    line_total_millimes bigint GENERATED ALWAYS AS
        (unit_price_millimes * quantity - discount_millimes) STORED,
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    return_eligible_snapshot boolean NOT NULL DEFAULT false,
    return_window_days_snapshot integer,
    CHECK (discount_millimes <= unit_price_millimes * quantity),
    CHECK (line_total_millimes >= 0),
    CHECK ((return_eligible_snapshot AND return_window_days_snapshot IS NOT NULL
                AND return_window_days_snapshot > 0)
        OR (NOT return_eligible_snapshot AND return_window_days_snapshot IS NULL)),
    CONSTRAINT order_items_variant_product_fk FOREIGN KEY (product_variant_id, product_id)
        REFERENCES product_variants(id, product_id),
    CONSTRAINT order_items_id_order_variant_unique UNIQUE (id, order_id, product_variant_id),
    CONSTRAINT order_items_id_order_unique UNIQUE (id, order_id)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);
CREATE INDEX order_items_variant_idx ON order_items(product_variant_id);

CREATE TABLE order_status_history (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    from_status text CHECK (from_status IN
        ('confirmed', 'sourcing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled')),
    to_status text NOT NULL CHECK (to_status IN
        ('confirmed', 'sourcing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled')),
    actor_user_id uuid REFERENCES users(id),
    actor_kind text NOT NULL CHECK (actor_kind IN ('admin', 'system')),
    note text,
    changed_at timestamptz NOT NULL DEFAULT now(),
    CHECK (from_status IS NULL OR from_status <> to_status),
    CHECK (actor_kind <> 'admin' OR actor_user_id IS NOT NULL)
);
CREATE INDEX order_status_history_order_idx ON order_status_history(order_id, changed_at, id);

CREATE TABLE procurement_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    supplier_id uuid NOT NULL REFERENCES suppliers(id),
    status text NOT NULL DEFAULT 'requested' CHECK (status IN
        ('requested', 'ordered', 'received', 'cancelled')),
    supplier_reference text,
    admin_user_id uuid NOT NULL REFERENCES users(id),
    expected_arrival_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT procurement_orders_id_order_unique UNIQUE (id, order_id)
);
CREATE INDEX procurement_orders_order_idx ON procurement_orders(order_id);
CREATE INDEX procurement_orders_supplier_status_idx ON procurement_orders(supplier_id, status);

CREATE TABLE procurement_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    procurement_order_id uuid NOT NULL,
    order_id uuid NOT NULL,
    order_item_id uuid NOT NULL,
    product_variant_id uuid NOT NULL,
    supplier_offer_id uuid,
    requested_quantity integer NOT NULL CHECK (requested_quantity BETWEEN 1 AND 10000),
    received_quantity integer NOT NULL DEFAULT 0
        CHECK (received_quantity >= 0 AND received_quantity <= requested_quantity),
    unit_purchase_price_millimes bigint CHECK (unit_purchase_price_millimes >= 0),
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    CONSTRAINT procurement_items_order_fk FOREIGN KEY (procurement_order_id, order_id)
        REFERENCES procurement_orders(id, order_id),
    CONSTRAINT procurement_items_exact_variant_fk FOREIGN KEY (order_item_id, order_id, product_variant_id)
        REFERENCES order_items(id, order_id, product_variant_id),
    CONSTRAINT procurement_items_offer_variant_fk FOREIGN KEY (supplier_offer_id, product_variant_id)
        REFERENCES supplier_offers(id, product_variant_id),
    CONSTRAINT procurement_items_line_unique UNIQUE (procurement_order_id, order_item_id)
);
CREATE INDEX procurement_items_order_item_idx ON procurement_items(order_item_id);
CREATE INDEX procurement_items_offer_idx ON procurement_items(supplier_offer_id);

CREATE TABLE return_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    requested_by_customer_id uuid REFERENCES users(id), -- NULL for an authenticated guest order link.
    customer_reason text NOT NULL CHECK (length(btrim(customer_reason)) > 0),
    status text NOT NULL DEFAULT 'requested' CHECK (status IN
        ('requested', 'reviewing', 'approved', 'rejected', 'received', 'refund_pending', 'refunded', 'cancelled')),
    reviewed_by_admin_id uuid REFERENCES users(id),
    admin_note text,
    requested_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    received_at timestamptz,
    CONSTRAINT return_requests_id_order_unique UNIQUE (id, order_id)
);
CREATE INDEX return_requests_order_status_idx ON return_requests(order_id, status);

CREATE TABLE return_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    return_request_id uuid NOT NULL,
    order_id uuid NOT NULL,
    order_item_id uuid NOT NULL,
    requested_quantity integer NOT NULL CHECK (requested_quantity BETWEEN 1 AND 10000),
    approved_quantity integer NOT NULL DEFAULT 0
        CHECK (approved_quantity >= 0 AND approved_quantity <= requested_quantity),
    reported_condition text,
    CONSTRAINT return_items_request_order_fk FOREIGN KEY (return_request_id, order_id)
        REFERENCES return_requests(id, order_id),
    CONSTRAINT return_items_line_order_fk FOREIGN KEY (order_item_id, order_id)
        REFERENCES order_items(id, order_id),
    CONSTRAINT return_items_line_unique UNIQUE (return_request_id, order_item_id)
);
CREATE INDEX return_items_order_item_idx ON return_items(order_item_id);

CREATE TABLE payment_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    provider text NOT NULL CHECK (provider IN ('flouci', 'd17', 'stripe', 'cash_on_delivery', 'other')),
    provider_reference text,
    idempotency_key text NOT NULL UNIQUE,
    amount_millimes bigint NOT NULL CHECK (amount_millimes > 0),
    captured_millimes bigint NOT NULL DEFAULT 0
        CHECK (captured_millimes >= 0 AND captured_millimes <= amount_millimes),
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    status text NOT NULL DEFAULT 'created' CHECK (status IN
        ('created', 'pending', 'authorized', 'captured', 'failed', 'cancelled')),
    captured_at timestamptz,
    recorded_by_admin_id uuid REFERENCES users(id),
    failure_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'captured' AND captured_millimes > 0 AND captured_at IS NOT NULL)
        OR (status <> 'captured' AND captured_millimes = 0 AND captured_at IS NULL)),
    CHECK (provider <> 'cash_on_delivery' OR status <> 'captured' OR recorded_by_admin_id IS NOT NULL),
    CONSTRAINT payment_attempts_id_order_unique UNIQUE (id, order_id)
);
CREATE INDEX payment_attempts_order_idx ON payment_attempts(order_id, status);
CREATE UNIQUE INDEX payment_attempts_provider_ref_idx ON payment_attempts(provider, provider_reference)
    WHERE provider_reference IS NOT NULL;

CREATE TABLE refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL,
    payment_attempt_id uuid NOT NULL,
    return_request_id uuid,
    provider text NOT NULL CHECK (provider IN ('flouci', 'd17', 'stripe', 'cash_on_delivery', 'other')),
    provider_reference text,
    idempotency_key text NOT NULL UNIQUE,
    amount_millimes bigint NOT NULL CHECK (amount_millimes > 0),
    merchandise_amount_millimes bigint NOT NULL
        CHECK (merchandise_amount_millimes >= 0 AND merchandise_amount_millimes <= amount_millimes),
    currency text NOT NULL DEFAULT 'TND' CHECK (currency = 'TND'),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled')),
    reason text NOT NULL,
    requested_by_admin_id uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    succeeded_at timestamptz,
    CHECK (status <> 'succeeded' OR succeeded_at IS NOT NULL),
    CONSTRAINT refunds_payment_order_fk FOREIGN KEY (payment_attempt_id, order_id)
        REFERENCES payment_attempts(id, order_id),
    CONSTRAINT refunds_return_order_fk FOREIGN KEY (return_request_id, order_id)
        REFERENCES return_requests(id, order_id)
);
CREATE INDEX refunds_order_status_idx ON refunds(order_id, status);
CREATE INDEX refunds_payment_idx ON refunds(payment_attempt_id);
CREATE INDEX refunds_return_idx ON refunds(return_request_id);
CREATE UNIQUE INDEX refunds_provider_ref_idx ON refunds(provider, provider_reference)
    WHERE provider_reference IS NOT NULL;

CREATE TABLE reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_item_id uuid NOT NULL UNIQUE REFERENCES order_items(id),
    reviewer_customer_id uuid REFERENCES users(id),
    rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body text CHECK (body IS NULL OR length(body) <= 5000),
    moderation_status text NOT NULL DEFAULT 'pending' CHECK (moderation_status IN ('pending', 'approved', 'rejected')),
    moderated_by_admin_id uuid REFERENCES users(id),
    moderated_at timestamptz,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    CHECK (moderation_status <> 'approved' OR
        (moderated_by_admin_id IS NOT NULL AND moderated_at IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX reviews_publication_idx ON reviews(moderation_status, submitted_at DESC);

CREATE TABLE review_media (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id uuid NOT NULL REFERENCES reviews(id),
    object_key text NOT NULL UNIQUE CHECK (length(btrim(object_key)) > 0),
    content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4')),
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
    scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'rejected')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_media_review_idx ON review_media(review_id);

CREATE TABLE loyalty_wallets (
    customer_id uuid PRIMARY KEY REFERENCES users(id),
    balance_points bigint NOT NULL DEFAULT 0,
    reserved_points bigint NOT NULL DEFAULT 0 CHECK (reserved_points >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- balance_points = sum(posted ledger deltas). Signed negative balance after refunds
-- is a PROPOSED design, not approved policy; a separate points-debt model remains an option.
-- reserved_points = sum(active checkout holds); available = max(0, balance - reserved).
-- Reserve only when balance - reserved >= 100 under a row lock.

CREATE TABLE loyalty_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL REFERENCES loyalty_wallets(customer_id),
    order_id uuid NOT NULL UNIQUE,
    points integer NOT NULL DEFAULT 100 CHECK (points = 100),
    status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    committed_at timestamptz,
    released_at timestamptz,
    release_reason text,
    CHECK ((status = 'reserved' AND committed_at IS NULL AND released_at IS NULL)
        OR (status = 'committed' AND committed_at IS NOT NULL AND released_at IS NULL)
        OR (status = 'released' AND committed_at IS NULL AND released_at IS NOT NULL)),
    CONSTRAINT loyalty_reservations_order_customer_fk FOREIGN KEY (order_id, customer_id)
        REFERENCES orders(id, customer_id),
    CONSTRAINT loyalty_reservations_id_order_customer_unique UNIQUE (id, order_id, customer_id)
);
CREATE INDEX loyalty_reservations_customer_status_idx ON loyalty_reservations(customer_id, status);
CREATE INDEX loyalty_reservations_expiry_idx ON loyalty_reservations(expires_at) WHERE status = 'reserved';

CREATE TABLE loyalty_ledger_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id uuid NOT NULL REFERENCES loyalty_wallets(customer_id),
    order_id uuid,
    reservation_id uuid,
    delta_points bigint NOT NULL CHECK (delta_points <> 0),
    reason text NOT NULL CHECK (reason IN ('earn', 'earn_adjustment', 'redeem', 'manual_adjustment')),
    idempotency_key text NOT NULL UNIQUE,
    actor_admin_id uuid REFERENCES users(id),
    note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (reason <> 'earn' OR delta_points > 0),
    CHECK (reason <> 'redeem' OR (delta_points = -100 AND reservation_id IS NOT NULL)),
    CHECK (reason NOT IN ('earn', 'earn_adjustment', 'redeem') OR order_id IS NOT NULL),
    CHECK (reason <> 'manual_adjustment' OR actor_admin_id IS NOT NULL),
    CHECK (reservation_id IS NULL OR reason = 'redeem'),
    CONSTRAINT loyalty_ledger_order_customer_fk FOREIGN KEY (order_id, customer_id)
        REFERENCES orders(id, customer_id),
    CONSTRAINT loyalty_ledger_reservation_fk FOREIGN KEY (reservation_id, order_id, customer_id)
        REFERENCES loyalty_reservations(id, order_id, customer_id)
);
CREATE INDEX loyalty_ledger_customer_created_idx ON loyalty_ledger_entries(customer_id, created_at, id);
CREATE INDEX loyalty_ledger_order_idx ON loyalty_ledger_entries(order_id);
CREATE UNIQUE INDEX loyalty_ledger_one_initial_earn_idx ON loyalty_ledger_entries(order_id) WHERE reason = 'earn';
CREATE UNIQUE INDEX loyalty_ledger_one_redemption_idx ON loyalty_ledger_entries(reservation_id) WHERE reason = 'redeem';

-- Optional phase-two menu assistant content; no customer symptom/chat logs.
CREATE TABLE evidence_sources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    doi text UNIQUE,
    title text NOT NULL,
    publication text NOT NULL,
    published_year smallint NOT NULL CHECK (published_year BETWEEN 1800 AND 2200),
    source_url text NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN
        ('systematic_review', 'clinical_trial', 'guideline', 'observational_study', 'other')),
    citation_count integer CHECK (citation_count >= 0),
    citation_count_observed_at timestamptz,
    evidence_summary text NOT NULL,
    evidence_strength text CHECK (evidence_strength IN ('high', 'moderate', 'low', 'uncertain')),
    approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected', 'revoked')),
    reviewed_by_user_id uuid REFERENCES users(id),
    reviewed_at timestamptz,
    review_due_at timestamptz,
    retracted_at timestamptz,
    CHECK (citation_count IS NULL OR citation_count_observed_at IS NOT NULL),
    CHECK (approval_status <> 'approved' OR
        (reviewed_by_user_id IS NOT NULL AND reviewed_at IS NOT NULL AND retracted_at IS NULL))
);

CREATE TABLE chatbot_nodes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    node_kind text NOT NULL CHECK (node_kind IN ('menu', 'answer', 'referral')),
    prompt_text text NOT NULL,
    answer_text text,
    active boolean NOT NULL DEFAULT false
);

CREATE TABLE chatbot_options (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id uuid NOT NULL REFERENCES chatbot_nodes(id),
    next_node_id uuid NOT NULL REFERENCES chatbot_nodes(id),
    code text NOT NULL,
    label text NOT NULL,
    display_order integer NOT NULL CHECK (display_order >= 0),
    UNIQUE (node_id, code),
    UNIQUE (node_id, display_order)
);
CREATE INDEX chatbot_options_next_node_idx ON chatbot_options(next_node_id);

CREATE TABLE chatbot_recommendations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id uuid NOT NULL REFERENCES chatbot_nodes(id),
    product_variant_id uuid NOT NULL REFERENCES product_variants(id),
    evidence_source_id uuid NOT NULL REFERENCES evidence_sources(id),
    rationale text NOT NULL,
    safety_notes text NOT NULL,
    reviewed_by_user_id uuid NOT NULL REFERENCES users(id),
    approved_at timestamptz NOT NULL,
    active boolean NOT NULL DEFAULT false,
    UNIQUE (node_id, product_variant_id, evidence_source_id)
);
CREATE INDEX chatbot_recommendations_variant_idx ON chatbot_recommendations(product_variant_id);
CREATE INDEX chatbot_recommendations_evidence_idx ON chatbot_recommendations(evidence_source_id);

CREATE TABLE webhook_receipts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider text NOT NULL,
    provider_event_id text NOT NULL,
    event_type text NOT NULL,
    order_id uuid REFERENCES orders(id),
    provider_object_reference text,
    amount_millimes bigint CHECK (amount_millimes >= 0),
    currency text CHECK (currency = 'TND'),
    normalized_outcome text CHECK (normalized_outcome IN
        ('pending', 'authorized', 'captured', 'failed', 'cancelled', 'refund_succeeded', 'refund_failed')),
    event_occurred_at timestamptz,
    payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    signature_verified_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processing', 'processed', 'failed', 'ignored')),
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    failure_code text,
    UNIQUE (provider, provider_event_id),
    CHECK (status NOT IN ('processed', 'ignored') OR processed_at IS NOT NULL)
);
-- Verify provider authentication/signature and replay rules before insertion.
-- Store deduplication and whitelisted normalized event fields for retries,
-- plus a hash; never store a raw card/payment payload.
CREATE INDEX webhook_receipts_status_idx ON webhook_receipts(status, received_at);
CREATE INDEX webhook_receipts_order_idx ON webhook_receipts(order_id);

CREATE TABLE outbox_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_key text NOT NULL UNIQUE,
    aggregate_type text NOT NULL,
    aggregate_id uuid NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    available_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error_code text
);
-- Payload contains a minimal resource reference, not card data, secret tokens,
-- or health answers. Consumers must tolerate duplicate delivery.
CREATE INDEX outbox_unpublished_idx ON outbox_messages(available_at, id) WHERE published_at IS NULL;

CREATE TABLE idempotency_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope text NOT NULL,
    request_owner_key text NOT NULL,
    idempotency_key text NOT NULL,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    status text NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'failed')),
    resource_type text,
    resource_id uuid,
    response_status smallint CHECK (response_status BETWEEN 100 AND 599),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    UNIQUE (scope, request_owner_key, idempotency_key),
    CHECK (status <> 'completed' OR response_status IS NOT NULL)
);
-- Owner key is a server-bound account or guest session identifier; it is not
-- an email address. Same key with a different request hash is a conflict.
CREATE INDEX idempotency_requests_expiry_idx ON idempotency_requests(expires_at);

COMMIT;
