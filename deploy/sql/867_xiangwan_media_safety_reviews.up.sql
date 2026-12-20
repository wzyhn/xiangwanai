-- Roll forward only. This is a named human review, not a malware-scanner claim.
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS xiangwan_media_safety_reviews(
 tenant_id UUID NOT NULL REFERENCES tenants(id),file_id UUID NOT NULL,
 operation_id UUID NOT NULL,sha256 TEXT NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
 policy_version TEXT NOT NULL CHECK(policy_version='xiangwan-media-human-review-v1'),
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 actor_id UUID NOT NULL REFERENCES principals(id),identity_link_id UUID NOT NULL,
 reviewed_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,file_id),UNIQUE(tenant_id,actor_id,operation_id),
 FOREIGN KEY(tenant_id,file_id) REFERENCES xiangwan_review_media_uploads(tenant_id,file_id)
);
DROP TRIGGER IF EXISTS trg_xiangwan_media_safety_immutable ON xiangwan_media_safety_reviews;
CREATE TRIGGER trg_xiangwan_media_safety_immutable BEFORE UPDATE OR DELETE ON xiangwan_media_safety_reviews FOR EACH ROW EXECUTE FUNCTION xiangwan_policy_history_immutable();
