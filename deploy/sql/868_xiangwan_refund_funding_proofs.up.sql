-- Roll forward only. Signed merchant-integration observations are evidence,
-- not another financial ledger. No values or configuration are seeded.
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS xiangwan_refund_funding_proofs(
 tenant_id UUID NOT NULL REFERENCES tenants(id),
 nonce UUID NOT NULL,case_id UUID NOT NULL,order_id UUID NOT NULL,operation_id UUID NOT NULL,
 merchant_config_generation_id UUID NOT NULL,
 payload_bytes BYTEA NOT NULL CHECK(octet_length(payload_bytes) BETWEEN 1 AND 8192),
 signature BYTEA NOT NULL CHECK(octet_length(signature)=64),
 key_fingerprint TEXT NOT NULL CHECK(key_fingerprint ~ '^[0-9a-f]{64}$'),
 observed_at TIMESTAMPTZ NOT NULL,verified_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,nonce),
 FOREIGN KEY(tenant_id,case_id) REFERENCES xiangwan_refund_cases(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES xiangwan_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,merchant_config_generation_id) REFERENCES xiangwan_payment_merchant_config_generations(tenant_id,id),
 CHECK(observed_at<=verified_at AND observed_at>=verified_at-interval '1 minute')
);
DROP TRIGGER IF EXISTS trg_xiangwan_refund_funding_proofs_immutable ON xiangwan_refund_funding_proofs;
CREATE TRIGGER trg_xiangwan_refund_funding_proofs_immutable BEFORE UPDATE OR DELETE ON xiangwan_refund_funding_proofs FOR EACH ROW EXECUTE FUNCTION xiangwan_policy_history_immutable();
