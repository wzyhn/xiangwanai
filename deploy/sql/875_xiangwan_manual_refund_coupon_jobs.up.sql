-- Cash completion remains durable when coupon policy or storage is unavailable.
-- This recovery queue never submits or approves a provider refund.
CREATE TABLE IF NOT EXISTS xiangwan_refund_coupon_jobs (
    tenant_id UUID NOT NULL,
    case_id UUID NOT NULL,
    order_id UUID NOT NULL,
    actor_id UUID NOT NULL REFERENCES principals(id),
    next_attempt_at TIMESTAMPTZ NOT NULL,
    attempt_count BIGINT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, case_id),
    FOREIGN KEY (tenant_id, case_id) REFERENCES xiangwan_refund_cases(tenant_id, id),
    FOREIGN KEY (tenant_id, order_id) REFERENCES xiangwan_orders(tenant_id, id),
    CHECK (updated_at >= created_at),
    CHECK (completed_at IS NULL OR (completed_at >= created_at AND completed_at <= updated_at))
);
CREATE INDEX IF NOT EXISTS xw_refund_coupon_jobs_due
    ON xiangwan_refund_coupon_jobs (tenant_id, next_attempt_at, case_id)
    WHERE completed_at IS NULL;

CREATE OR REPLACE FUNCTION xiangwan_guard_refund_coupon_job()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'Refund coupon recovery evidence is retained' USING ERRCODE='23514';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.tenant_id, NEW.case_id, NEW.order_id, NEW.actor_id, NEW.created_at)
            IS DISTINCT FROM (OLD.tenant_id, OLD.case_id, OLD.order_id, OLD.actor_id, OLD.created_at)
            OR OLD.completed_at IS NOT NULL
            OR NEW.attempt_count < OLD.attempt_count THEN
            RAISE EXCEPTION 'Refund coupon recovery identity is immutable' USING ERRCODE='23514';
        END IF;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM xiangwan_refund_cases c
        JOIN xiangwan_orders o ON o.tenant_id=c.tenant_id AND o.id=c.order_id
        WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.case_id AND c.order_id=NEW.order_id
          AND c.refund_status='refunded' AND c.successful_refund_cents=o.actual_paid_cents AND c.handled_by=NEW.actor_id
          AND o.discount_cents>0
    ) THEN
        RAISE EXCEPTION 'Coupon recovery requires a completed full cash refund' USING ERRCODE='23514';
    END IF;
    IF NEW.completed_at IS NOT NULL AND NOT (
        EXISTS (
            SELECT 1 FROM xiangwan_coupon_entries released
            WHERE released.tenant_id=NEW.tenant_id AND released.order_id=NEW.order_id
              AND released.entry_type='released'
              AND NOT EXISTS (
                  SELECT 1 FROM xiangwan_coupon_entries redeemed
                  WHERE redeemed.tenant_id=NEW.tenant_id AND redeemed.order_id=NEW.order_id
                    AND redeemed.entry_type='redeemed'
              )
        ) OR EXISTS (
            SELECT 1 FROM xiangwan_coupon_entries adjustment
            JOIN xiangwan_coupon_entries redeemed
              ON redeemed.tenant_id=adjustment.tenant_id AND redeemed.id=adjustment.related_entry_id
            WHERE adjustment.tenant_id=NEW.tenant_id AND adjustment.order_id=NEW.order_id
              AND adjustment.refund_case_id=NEW.case_id AND adjustment.entry_type IN ('restored','forfeited')
              AND redeemed.order_id=NEW.order_id AND redeemed.entry_type='redeemed'
        )
    ) THEN
        RAISE EXCEPTION 'Coupon recovery completion lacks its ledger fact' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_xw_refund_coupon_job_guard ON xiangwan_refund_coupon_jobs;
CREATE TRIGGER trg_xw_refund_coupon_job_guard
BEFORE INSERT OR UPDATE OR DELETE ON xiangwan_refund_coupon_jobs
FOR EACH ROW EXECUTE FUNCTION xiangwan_guard_refund_coupon_job();
DROP TRIGGER IF EXISTS trg_xw_refund_coupon_job_no_truncate ON xiangwan_refund_coupon_jobs;
CREATE TRIGGER trg_xw_refund_coupon_job_no_truncate
BEFORE TRUNCATE ON xiangwan_refund_coupon_jobs
FOR EACH STATEMENT EXECUTE FUNCTION xiangwan_guard_refund_coupon_job();

CREATE OR REPLACE FUNCTION xiangwan_assert_coupon_refund_state(
    target_tenant_id UUID,
    target_order_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    order_record xiangwan_orders%ROWTYPE;
    full_refund BOOLEAN;
    zero_cancelled BOOLEAN;
    redeemed_count BIGINT;
    released_count BIGINT;
    adjustment_count BIGINT;
BEGIN
    SELECT *
      INTO order_record
      FROM xiangwan_orders
     WHERE tenant_id = target_tenant_id
       AND id = target_order_id;
    IF NOT FOUND OR order_record.discount_cents = 0 THEN
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1
          FROM xiangwan_refund_cases AS refund_case
         WHERE refund_case.tenant_id = target_tenant_id
           AND refund_case.order_id = target_order_id
           AND refund_case.refund_status = 'refunded'
           AND refund_case.successful_refund_cents =
               order_record.actual_paid_cents
    ) INTO full_refund;

    SELECT order_record.payment_status = 'settled_zero'
        AND EXISTS (
            SELECT 1
              FROM xiangwan_registrations AS registration_record
             WHERE registration_record.tenant_id = target_tenant_id
               AND registration_record.id = order_record.registration_id
               AND registration_record.participation_status = 'cancelled'
        )
      INTO zero_cancelled;

    SELECT
        COUNT(*) FILTER (WHERE entry_type = 'redeemed'),
        COUNT(*) FILTER (WHERE entry_type = 'released'),
        COUNT(*) FILTER (WHERE entry_type IN ('restored', 'forfeited'))
      INTO redeemed_count, released_count, adjustment_count
      FROM xiangwan_coupon_entries
     WHERE tenant_id = target_tenant_id
       AND order_id = target_order_id;

    IF adjustment_count > 0
        AND (redeemed_count <> 1 OR adjustment_count <> 1) THEN
        RAISE EXCEPTION 'Coupon refund adjustment is ambiguous'
            USING ERRCODE = '23514',
                  CONSTRAINT = 'xw_coupon_refund_adjustment_facts';
    END IF;
    -- On a late payment the hold may already have released the coupon.
    -- There is no redemption to restore in that case.
    IF full_refund AND NOT zero_cancelled AND adjustment_count = 0 THEN
        IF redeemed_count = 0 AND released_count = 1 THEN
            RETURN;
        END IF;
        IF redeemed_count = 1 AND released_count = 0 THEN
            -- Cash completion may defer coupon work through its durable recovery task.
            IF EXISTS (
                SELECT 1 FROM xiangwan_refund_coupon_jobs job
                WHERE job.tenant_id=target_tenant_id AND job.order_id=target_order_id
                  AND job.completed_at IS NULL
            ) THEN
                RETURN;
            END IF;
            IF EXISTS (
                SELECT 1
                FROM xiangwan_refund_executions execution
                JOIN xiangwan_refund_cases refund_case
                  ON refund_case.tenant_id=execution.tenant_id AND refund_case.id=execution.case_id
                WHERE execution.tenant_id=target_tenant_id
                  AND execution.order_id=target_order_id
                  AND execution.execution_status='SUCCESS'
                  AND execution.last_error='coupon_adjustment_pending'
                  AND execution.refund_cents=order_record.actual_paid_cents
                  AND refund_case.refund_status='refunded'
                  AND refund_case.successful_refund_cents=execution.refund_cents
                  AND refund_case.external_refund_id=execution.provider_refund_id
            ) THEN
                RETURN;
            END IF;
        END IF;
    END IF;
    IF (full_refund OR zero_cancelled)
        AND (redeemed_count <> 1 OR adjustment_count <> 1) THEN
        RAISE EXCEPTION 'terminal Coupon cancellation lacks policy adjustment'
            USING ERRCODE = '23514',
                  CONSTRAINT = 'xw_coupon_terminal_adjustment';
    END IF;
END;
$$;
