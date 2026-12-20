-- A trusted CLOSED observation ends the original provider execution. Keep
-- that evidence immutable and allow the existing two-person manual flow.
CREATE OR REPLACE FUNCTION xiangwan_guard_automatic_refund_case()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    execution xiangwan_refund_executions%ROWTYPE;
BEGIN
    IF TG_OP = 'INSERT' AND NEW.refund_status = 'pending_manual' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO execution FROM xiangwan_refund_executions
      WHERE tenant_id = NEW.tenant_id AND case_id = NEW.id;

    IF FOUND AND execution.execution_status <> 'CLOSED' THEN
        IF NEW.handled_by IS DISTINCT FROM execution.approved_by
           OR (execution.execution_status = 'SUCCESS' AND
               (NEW.refund_status <> 'refunded'
                OR NEW.successful_refund_cents <> execution.refund_cents
                OR NEW.external_refund_id IS DISTINCT FROM execution.provider_refund_id))
           OR (execution.execution_status <> 'SUCCESS' AND
               (NEW.refund_status <> 'processing' OR NEW.successful_refund_cents <> 0
                OR NEW.processing_started_at IS DISTINCT FROM execution.approved_at)) THEN
            RAISE EXCEPTION 'automatic refund cannot be overridden by manual evidence' USING ERRCODE = '23514';
        END IF;
    ELSIF NEW.refund_status = 'refunded' AND (
        NEW.successful_refund_cents <> NEW.requested_refund_cents
        OR (execution.execution_status = 'CLOSED'
            AND NEW.external_refund_id IS NOT DISTINCT FROM execution.provider_refund_id)
    ) THEN
        RAISE EXCEPTION 'automatic refund cannot be overridden by manual evidence' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
