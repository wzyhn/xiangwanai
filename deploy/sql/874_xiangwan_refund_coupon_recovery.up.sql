-- Keep the existing deferred coupon guard for all paths except proven automatic settlement with a durable retry.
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
            -- Only a verified automatic cash result may defer coupon work.
            -- All manual and zero-settlement paths retain the original guard.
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
