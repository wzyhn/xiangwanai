-- One release of existing prepay parameters per signed NOTPAY query version.
CREATE TABLE IF NOT EXISTS xiangwan_payment_cashier_retries (
    tenant_id UUID NOT NULL,
    order_id UUID NOT NULL,
    query_version BIGINT NOT NULL CHECK (query_version > 0),
    claimed_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, order_id, query_version),
    FOREIGN KEY (tenant_id, order_id) REFERENCES xiangwan_orders (tenant_id, id)
);

DROP TRIGGER IF EXISTS trg_xw_cashier_retry_immutable ON xiangwan_payment_cashier_retries;
CREATE TRIGGER trg_xw_cashier_retry_immutable
BEFORE UPDATE OR DELETE ON xiangwan_payment_cashier_retries
FOR EACH ROW EXECUTE FUNCTION xiangwan_reject_payment_evidence_mutation();

DROP TRIGGER IF EXISTS trg_xw_cashier_retry_no_truncate ON xiangwan_payment_cashier_retries;
CREATE TRIGGER trg_xw_cashier_retry_no_truncate
BEFORE TRUNCATE ON xiangwan_payment_cashier_retries
FOR EACH STATEMENT EXECUTE FUNCTION xiangwan_reject_payment_evidence_mutation();
