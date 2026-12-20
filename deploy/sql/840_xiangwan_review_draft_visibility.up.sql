-- Roll forward: saving a first managed draft must not hide existing typed
-- review publications. Only an explicit publish/unpublish takes over the
-- visibility pointer. No historical state/publication facts are rewritten.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION xiangwan_review_relation_visible(t UUID,i UUID,r UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
    SELECT COALESCE((
        SELECT COALESCE(published_relation_id=r, FALSE)
        FROM xiangwan_review_state_versions
        WHERE tenant_id=t AND instance_id=i AND action IN ('publish','unpublish')
        ORDER BY version DESC LIMIT 1
    ), TRUE);
$$;

-- This remains an additional gate. Public readers still require the exact
-- snapshot, approval, publication, target version and governance predicates.
-- A new draft has no publication and cannot become public through this gate.
