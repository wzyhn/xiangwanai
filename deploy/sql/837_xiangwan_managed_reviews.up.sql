-- Roll forward only; no legacy data is copied, deleted or backfilled.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS xiangwan_review_state_versions (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    instance_id UUID NOT NULL,
    version BIGINT NOT NULL CHECK (version > 0),
    draft_relation_id UUID,
    published_relation_id UUID,
    action TEXT NOT NULL CHECK (action IN ('save','publish','unpublish')),
    operation_id UUID NOT NULL,
    request_digest TEXT NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
    created_by UUID NOT NULL REFERENCES principals(id),
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id,instance_id,version),
    UNIQUE (tenant_id,created_by,operation_id),
    FOREIGN KEY (tenant_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id),
    FOREIGN KEY (tenant_id,draft_relation_id) REFERENCES xiangwan_resource_relations(tenant_id,id),
    FOREIGN KEY (tenant_id,published_relation_id) REFERENCES xiangwan_resource_relations(tenant_id,id),
    CHECK (draft_relation_id IS NOT NULL),
    CHECK (action <> 'publish' OR published_relation_id = draft_relation_id),
    CHECK (action <> 'unpublish' OR published_relation_id IS NULL)
);

CREATE TABLE IF NOT EXISTS xiangwan_instance_review_selections (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    instance_id UUID NOT NULL,
    version BIGINT NOT NULL CHECK (version > 0),
    selected_instance_id UUID,
    operation_id UUID NOT NULL,
    request_digest TEXT NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
    created_by UUID NOT NULL REFERENCES principals(id),
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id,instance_id,version),
    UNIQUE (tenant_id,created_by,operation_id),
    FOREIGN KEY (tenant_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id),
    FOREIGN KEY (tenant_id,selected_instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id),
    CHECK (selected_instance_id IS NULL OR selected_instance_id <> instance_id)
);

CREATE OR REPLACE FUNCTION xiangwan_review_versions_append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Xiangwan review history is append only' USING ERRCODE='23514';
END;
$$;
DROP TRIGGER IF EXISTS trg_xiangwan_review_state_append_only ON xiangwan_review_state_versions;
CREATE TRIGGER trg_xiangwan_review_state_append_only BEFORE UPDATE OR DELETE ON xiangwan_review_state_versions
FOR EACH ROW EXECUTE FUNCTION xiangwan_review_versions_append_only();
DROP TRIGGER IF EXISTS trg_xiangwan_review_selection_append_only ON xiangwan_instance_review_selections;
CREATE TRIGGER trg_xiangwan_review_selection_append_only BEFORE UPDATE OR DELETE ON xiangwan_instance_review_selections
FOR EACH ROW EXECUTE FUNCTION xiangwan_review_versions_append_only();

-- Additional visibility gate; it never replaces the existing approved chain.
-- Existing explicit publications remain facts until a managed state exists.
CREATE OR REPLACE FUNCTION xiangwan_review_relation_visible(t UUID,i UUID,r UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
    SELECT COALESCE((SELECT published_relation_id=r FROM xiangwan_review_state_versions
        WHERE tenant_id=t AND instance_id=i ORDER BY version DESC LIMIT 1),
        NOT EXISTS(SELECT 1 FROM xiangwan_review_state_versions WHERE tenant_id=t AND instance_id=i));
$$;

CREATE OR REPLACE FUNCTION xiangwan_has_public_review(t UUID,i UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
SELECT EXISTS (
    SELECT 1 FROM xiangwan_activity_instances a
    JOIN xiangwan_resource_relations r ON r.tenant_id=a.tenant_id AND r.instance_id=a.id
        AND r.series_id=a.series_id AND r.relation_kind='instance_review' AND r.session_id IS NULL
        AND r.access_policy='public' AND r.expected_target_version=a.version
    JOIN xiangwan_resource_publications p ON p.tenant_id=r.tenant_id AND p.relation_id=r.id
        AND p.content_id=r.content_id AND p.content_revision_at=r.content_revision_at
        AND p.expected_target_version=r.expected_target_version AND p.access_policy=r.access_policy
    JOIN xiangwan_resource_content_snapshots s ON s.tenant_id=r.tenant_id AND s.relation_id=r.id
        AND s.content_id=r.content_id AND s.content_revision_at=r.content_revision_at
    JOIN xiangwan_resource_moderation_observations m ON m.tenant_id=r.tenant_id AND m.id=p.approval_observation_id
        AND m.relation_id=r.id AND m.content_id=r.content_id AND m.content_revision_at=r.content_revision_at
        AND m.subject_digest=s.subject_digest AND m.decision='approved'
    JOIN contents c ON c.id=r.content_id AND c.tenant_id=r.tenant_id AND c.principal_id=r.created_by
        AND c.type='review' AND c.visibility='private' AND c.status IN ('active','reviewing')
        AND c.deleted_at IS NULL AND c.updated_at=r.content_revision_at
    WHERE a.tenant_id=t AND a.id=i AND a.status IN ('completed','archived')
        AND a.completed_at IS NOT NULL AND a.completed_at<=now()
        AND xiangwan_review_relation_visible(t,i,r.id)
        AND NOT EXISTS(SELECT 1 FROM xiangwan_review_resource_replacements x WHERE x.tenant_id=t AND x.previous_relation_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=c.id)
);
$$;

-- Protect only the current draft and live publication from cover-file GC.
CREATE OR REPLACE FUNCTION xiangwan_managed_review_image_referenced(t UUID,f TEXT)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
SELECT EXISTS (
 SELECT 1 FROM (SELECT DISTINCT ON (instance_id) draft_relation_id,published_relation_id
 FROM xiangwan_review_state_versions WHERE tenant_id=t ORDER BY instance_id,version DESC) state
 JOIN xiangwan_resource_relations r ON r.tenant_id=t AND (r.id=state.draft_relation_id OR r.id=state.published_relation_id)
 JOIN blocks b ON b.content_id=r.content_id AND b.type='image'
 WHERE b.data::text LIKE '%' || f || '%'
);
$$;
