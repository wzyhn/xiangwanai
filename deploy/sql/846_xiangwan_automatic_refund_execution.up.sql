-- New approval/delivery records. Runtime activation is a separate merchant
-- capability decision; this migration neither submits nor fabricates refunds.
CREATE TABLE IF NOT EXISTS xiangwan_refund_executions (
    tenant_id UUID NOT NULL,
    case_id UUID NOT NULL,
    order_id UUID NOT NULL,
    operation_id UUID NOT NULL,
    approved_by UUID NOT NULL REFERENCES principals(id),
    identity_link_id UUID NOT NULL,
    merchant_config_generation_id UUID NOT NULL,
    expected_case_version BIGINT NOT NULL CHECK (expected_case_version > 0),
    app_id VARCHAR(64) NOT NULL,
    merchant_id VARCHAR(32) NOT NULL,
    out_refund_no VARCHAR(64) NOT NULL,
    refund_cents BIGINT NOT NULL CHECK (refund_cents > 0),
    request_snapshot JSONB NOT NULL CHECK (JSONB_TYPEOF(request_snapshot) = 'object'),
    funding_snapshot JSONB NOT NULL CHECK (JSONB_TYPEOF(funding_snapshot) = 'object'),
    operator_note VARCHAR(1000) NOT NULL,
    approved_at TIMESTAMPTZ NOT NULL,
    execution_status VARCHAR(24) NOT NULL DEFAULT 'queued'
        CHECK (execution_status IN ('queued', 'unknown', 'PROCESSING', 'ABNORMAL', 'CLOSED', 'SUCCESS')),
    attempt_count BIGINT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    owner_token UUID,
    lease_expires_at TIMESTAMPTZ,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    last_error VARCHAR(64),
    provider_refund_id VARCHAR(64),
    success_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, case_id),
    UNIQUE (tenant_id, operation_id),
    UNIQUE (merchant_id, out_refund_no),
    FOREIGN KEY (tenant_id, case_id) REFERENCES xiangwan_refund_cases(tenant_id, id),
    FOREIGN KEY (tenant_id, order_id) REFERENCES xiangwan_orders(tenant_id, id),
    FOREIGN KEY (tenant_id, identity_link_id) REFERENCES xiangwan_admin_identity_links(tenant_id, id),
    FOREIGN KEY (tenant_id, merchant_config_generation_id)
        REFERENCES xiangwan_payment_merchant_config_generations(tenant_id, id),
    CHECK ((owner_token IS NULL) = (lease_expires_at IS NULL)),
    CHECK ((execution_status = 'SUCCESS') = (success_at IS NOT NULL)),
    CHECK (execution_status NOT IN ('PROCESSING', 'ABNORMAL', 'CLOSED', 'SUCCESS') OR provider_refund_id IS NOT NULL),
    CHECK (updated_at >= approved_at AND (success_at IS NULL OR success_at <= updated_at))
);

CREATE INDEX IF NOT EXISTS xw_refund_execution_due_idx
    ON xiangwan_refund_executions (tenant_id, next_attempt_at, case_id)
    WHERE execution_status NOT IN ('SUCCESS', 'CLOSED');

CREATE TABLE IF NOT EXISTS xiangwan_refund_provider_observations (
    tenant_id UUID NOT NULL,
    case_id UUID NOT NULL,
    source VARCHAR(24) NOT NULL CHECK (source IN ('provider_response', 'notification')),
    source_key VARCHAR(128) NOT NULL,
    payload_digest CHAR(64) NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
    status VARCHAR(16) NOT NULL CHECK (status IN ('PROCESSING', 'ABNORMAL', 'CLOSED', 'SUCCESS')),
    refund_id VARCHAR(64) NOT NULL,
    refund_cents BIGINT NOT NULL CHECK (refund_cents > 0),
    total_cents BIGINT NOT NULL CHECK (total_cents >= refund_cents),
    success_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, source, source_key),
    FOREIGN KEY (tenant_id, case_id) REFERENCES xiangwan_refund_executions(tenant_id, case_id),
    CHECK ((status = 'SUCCESS') = (success_at IS NOT NULL)),
    CHECK (success_at IS NULL OR success_at <= observed_at)
);

CREATE OR REPLACE FUNCTION xiangwan_guard_refund_execution()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    current_case xiangwan_refund_cases%ROWTYPE;
    current_order xiangwan_orders%ROWTYPE;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT * INTO STRICT current_case FROM xiangwan_refund_cases
          WHERE tenant_id = NEW.tenant_id AND id = NEW.case_id;
        SELECT * INTO STRICT current_order FROM xiangwan_orders
          WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id;
        IF current_case.order_id <> NEW.order_id
           OR current_case.refund_status <> 'pending_manual'
           OR current_case.version <> NEW.expected_case_version
           OR current_case.version <> 1
           OR current_order.payment_status <> 'paid_confirmed'
           OR current_order.actual_paid_cents IS NULL
           OR current_order.wechat_transaction_id IS NULL
           OR NEW.refund_cents > current_case.requested_refund_cents
           OR NEW.app_id IS DISTINCT FROM current_order.payment_app_id
           OR NEW.merchant_id IS DISTINCT FROM current_order.payment_merchant_id
           OR NEW.merchant_config_generation_id IS DISTINCT FROM current_order.merchant_config_generation_id
           OR NEW.request_snapshot ->> 'MerchantID' IS DISTINCT FROM NEW.merchant_id
           OR NEW.request_snapshot ->> 'OutTradeNo' IS DISTINCT FROM current_order.merchant_order_no
           OR NEW.request_snapshot ->> 'TransactionID' IS DISTINCT FROM current_order.wechat_transaction_id
           OR NEW.request_snapshot ->> 'OutRefundNo' IS DISTINCT FROM NEW.out_refund_no
           OR (NEW.request_snapshot ->> 'TotalCents')::BIGINT IS DISTINCT FROM current_order.actual_paid_cents
           OR (NEW.request_snapshot ->> 'RefundCents')::BIGINT IS DISTINCT FROM NEW.refund_cents
           OR NEW.execution_status <> 'queued' OR NEW.attempt_count <> 0
           OR NEW.owner_token IS NOT NULL OR NEW.provider_refund_id IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM xiangwan_admin_identity_links identity_link
                WHERE identity_link.tenant_id = NEW.tenant_id AND identity_link.id = NEW.identity_link_id
                  AND identity_link.principal_id = NEW.approved_by AND identity_link.link_status = 'active') THEN
            RAISE EXCEPTION 'invalid xiangwan automatic refund approval snapshot' USING ERRCODE = '23514';
        END IF;
    ELSE
        IF ROW(NEW.tenant_id, NEW.case_id, NEW.order_id, NEW.operation_id, NEW.approved_by,
               NEW.identity_link_id, NEW.merchant_config_generation_id, NEW.expected_case_version,
               NEW.app_id, NEW.merchant_id, NEW.out_refund_no, NEW.refund_cents,
               NEW.request_snapshot, NEW.funding_snapshot, NEW.operator_note, NEW.approved_at)
           IS DISTINCT FROM
           ROW(OLD.tenant_id, OLD.case_id, OLD.order_id, OLD.operation_id, OLD.approved_by,
               OLD.identity_link_id, OLD.merchant_config_generation_id, OLD.expected_case_version,
               OLD.app_id, OLD.merchant_id, OLD.out_refund_no, OLD.refund_cents,
               OLD.request_snapshot, OLD.funding_snapshot, OLD.operator_note, OLD.approved_at)
           OR NEW.attempt_count < OLD.attempt_count OR NEW.updated_at < OLD.updated_at
           OR (OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id)
           OR (OLD.execution_status IN ('SUCCESS', 'CLOSED') AND
               ROW(NEW.execution_status, NEW.success_at, NEW.attempt_count) IS DISTINCT FROM
               ROW(OLD.execution_status, OLD.success_at, OLD.attempt_count))
           OR (OLD.execution_status = 'ABNORMAL' AND NEW.execution_status NOT IN ('ABNORMAL', 'SUCCESS', 'CLOSED')) THEN
            RAISE EXCEPTION 'immutable xiangwan refund approval or terminal result' USING ERRCODE = '23514';
        END IF;
        IF NEW.execution_status IN ('PROCESSING', 'ABNORMAL', 'CLOSED', 'SUCCESS')
           AND NOT EXISTS (
               SELECT 1 FROM xiangwan_refund_provider_observations observation
                WHERE observation.tenant_id = NEW.tenant_id AND observation.case_id = NEW.case_id
                  AND observation.status = NEW.execution_status
                  AND observation.refund_id = NEW.provider_refund_id
                  AND observation.refund_cents = NEW.refund_cents
                  AND observation.total_cents = (NEW.request_snapshot ->> 'TotalCents')::BIGINT
                  AND observation.success_at IS NOT DISTINCT FROM NEW.success_at
           ) THEN
            RAISE EXCEPTION 'provider refund result requires matching observation' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_xw_refund_execution_guard ON xiangwan_refund_executions;
CREATE TRIGGER trg_xw_refund_execution_guard BEFORE INSERT OR UPDATE
    ON xiangwan_refund_executions FOR EACH ROW EXECUTE FUNCTION xiangwan_guard_refund_execution();

CREATE OR REPLACE FUNCTION xiangwan_guard_automatic_refund_case()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    execution xiangwan_refund_executions%ROWTYPE;
BEGIN
    -- Payment/cancellation workers only create new pending cases and keep
    -- their existing least-privilege grants. A not-yet-inserted case cannot
    -- already have an execution because its foreign key is immediate.
    IF TG_OP = 'INSERT' AND NEW.refund_status = 'pending_manual' THEN
        RETURN NEW;
    END IF;
    SELECT * INTO execution FROM xiangwan_refund_executions
      WHERE tenant_id = NEW.tenant_id AND case_id = NEW.id;
    IF FOUND THEN
        IF NEW.handled_by IS DISTINCT FROM execution.approved_by
           OR (execution.execution_status = 'SUCCESS' AND
               (NEW.refund_status <> 'refunded' OR NEW.successful_refund_cents <> execution.refund_cents
                OR NEW.external_refund_id IS DISTINCT FROM execution.provider_refund_id))
           OR (execution.execution_status = 'CLOSED' AND NEW.refund_status <> 'failed')
           OR (execution.execution_status NOT IN ('SUCCESS', 'CLOSED') AND
               (NEW.refund_status <> 'processing' OR NEW.successful_refund_cents <> 0
                OR NEW.processing_started_at IS DISTINCT FROM execution.approved_at)) THEN
            RAISE EXCEPTION 'automatic refund cannot be overridden by manual evidence' USING ERRCODE = '23514';
        END IF;
    ELSIF NEW.refund_status = 'refunded' AND NEW.successful_refund_cents <> NEW.requested_refund_cents THEN
        RAISE EXCEPTION 'partial refund requires approved provider execution' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

-- Preserve every original state requirement, allowing a provider-proven partial
-- success only through the additional automatic-refund guard above.
ALTER TABLE xiangwan_refund_cases DROP CONSTRAINT IF EXISTS xiangwan_refund_cases_state_shape_check;
ALTER TABLE xiangwan_refund_cases ADD CONSTRAINT xiangwan_refund_cases_state_shape_check CHECK (
    (refund_status = 'pending_manual' AND successful_refund_cents = 0 AND processing_started_at IS NULL
     AND resolved_at IS NULL AND handled_by IS NULL AND external_refund_id IS NULL
     AND evidence_reference IS NULL AND failure_reason IS NULL)
    OR (refund_status = 'processing' AND successful_refund_cents = 0 AND processing_started_at IS NOT NULL
        AND resolved_at IS NULL AND handled_by IS NOT NULL AND external_refund_id IS NULL
        AND evidence_reference IS NULL AND failure_reason IS NULL)
    OR (refund_status = 'refunded' AND successful_refund_cents > 0
        AND successful_refund_cents <= requested_refund_cents AND resolved_at IS NOT NULL AND handled_by IS NOT NULL
        AND (BTRIM(COALESCE(external_refund_id, '')) <> '' OR BTRIM(COALESCE(evidence_reference, '')) <> '')
        AND failure_reason IS NULL)
    OR (refund_status IN ('failed', 'rejected') AND successful_refund_cents = 0
        AND resolved_at IS NOT NULL AND handled_by IS NOT NULL AND BTRIM(COALESCE(failure_reason, '')) <> '')
);

DROP TRIGGER IF EXISTS trg_xw_refund_automatic_case_guard ON xiangwan_refund_cases;
CREATE TRIGGER trg_xw_refund_automatic_case_guard BEFORE INSERT OR UPDATE
    ON xiangwan_refund_cases FOR EACH ROW EXECUTE FUNCTION xiangwan_guard_automatic_refund_case();

-- Approved financial facts and provider observations are retained immutably.
DROP TRIGGER IF EXISTS trg_xw_refund_execution_no_delete ON xiangwan_refund_executions;
CREATE TRIGGER trg_xw_refund_execution_no_delete BEFORE DELETE ON xiangwan_refund_executions
    FOR EACH ROW EXECUTE FUNCTION xiangwan_reject_refund_case_removal();
DROP TRIGGER IF EXISTS trg_xw_refund_execution_no_truncate ON xiangwan_refund_executions;
CREATE TRIGGER trg_xw_refund_execution_no_truncate BEFORE TRUNCATE ON xiangwan_refund_executions
    FOR EACH STATEMENT EXECUTE FUNCTION xiangwan_reject_refund_case_removal();
DROP TRIGGER IF EXISTS trg_xw_refund_observation_immutable ON xiangwan_refund_provider_observations;
CREATE TRIGGER trg_xw_refund_observation_immutable BEFORE UPDATE OR DELETE ON xiangwan_refund_provider_observations
    FOR EACH ROW EXECUTE FUNCTION xiangwan_reject_refund_case_removal();
DROP TRIGGER IF EXISTS trg_xw_refund_observation_no_truncate ON xiangwan_refund_provider_observations;
CREATE TRIGGER trg_xw_refund_observation_no_truncate BEFORE TRUNCATE ON xiangwan_refund_provider_observations
    FOR EACH STATEMENT EXECUTE FUNCTION xiangwan_reject_refund_case_removal();
