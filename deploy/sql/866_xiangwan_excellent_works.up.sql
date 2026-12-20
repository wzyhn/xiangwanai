-- Roll forward only. Work bodies remain private shared Content revisions;
-- their publication reuses the existing exact resource safety chain.
SET LOCAL lock_timeout='5s';
ALTER TABLE xiangwan_resource_relations DROP CONSTRAINT xw_resource_relations_kind_check;
ALTER TABLE xiangwan_resource_relations ADD CONSTRAINT xw_resource_relations_kind_check CHECK(relation_kind IN ('instance_review','session_resources','excellent_work'));
ALTER TABLE xiangwan_resource_relations DROP CONSTRAINT xw_resource_relations_shape_check;
ALTER TABLE xiangwan_resource_relations ADD CONSTRAINT xw_resource_relations_shape_check CHECK(
 (relation_kind IN ('instance_review','excellent_work') AND session_id IS NULL AND access_policy='public') OR
 (relation_kind='session_resources' AND session_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS xiangwan_work_versions(
 tenant_id UUID NOT NULL REFERENCES tenants(id),work_id UUID NOT NULL,version BIGINT NOT NULL CHECK(version>=1),
 instance_id UUID NOT NULL,author_id UUID NOT NULL REFERENCES principals(id),
 kind TEXT NOT NULL CHECK(kind IN ('image','video','link')),
 cover_image_url TEXT NOT NULL CHECK(length(cover_image_url) BETWEEN 1 AND 2048),
 draft_relation_id UUID NOT NULL,published_relation_id UUID,published_version BIGINT,
 sort_order INTEGER NOT NULL CHECK(sort_order BETWEEN 0 AND 10000),
 public_sort_order INTEGER NOT NULL CHECK(public_sort_order BETWEEN 0 AND 10000),
 ever_published BOOLEAN NOT NULL,deleted_at TIMESTAMPTZ,
 action TEXT NOT NULL CHECK(action IN ('save','publish','unpublish','sort','delete')),
 reason TEXT NOT NULL,actor_id UUID NOT NULL REFERENCES principals(id),identity_link_id UUID NOT NULL,
 operation_id UUID NOT NULL,request_digest TEXT NOT NULL CHECK(request_digest ~ '^[0-9a-f]{64}$'),created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,work_id,version),UNIQUE(tenant_id,actor_id,operation_id),
 FOREIGN KEY(tenant_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_relation_id) REFERENCES xiangwan_resource_relations(tenant_id,id),
 FOREIGN KEY(tenant_id,published_relation_id) REFERENCES xiangwan_resource_relations(tenant_id,id),
 CHECK((published_relation_id IS NULL AND published_version IS NULL) OR (published_relation_id IS NOT NULL AND published_version IS NOT NULL AND ever_published)),
 CHECK(deleted_at IS NULL OR published_relation_id IS NULL)
);
CREATE TABLE IF NOT EXISTS xiangwan_works(
 tenant_id UUID NOT NULL,work_id UUID NOT NULL,version BIGINT NOT NULL,
 PRIMARY KEY(tenant_id,work_id),
 FOREIGN KEY(tenant_id,work_id,version) REFERENCES xiangwan_work_versions(tenant_id,work_id,version)
);
CREATE INDEX IF NOT EXISTS idx_xiangwan_works_author ON xiangwan_work_versions(tenant_id,author_id,work_id,version);
DROP TRIGGER IF EXISTS trg_xiangwan_work_history_immutable ON xiangwan_work_versions;
CREATE TRIGGER trg_xiangwan_work_history_immutable BEFORE UPDATE OR DELETE ON xiangwan_work_versions FOR EACH ROW EXECUTE FUNCTION xiangwan_policy_history_immutable();
-- This new FK was added after migration 864's inventory was frozen.
DROP TRIGGER IF EXISTS trg_xiangwan_work_live_instance ON xiangwan_work_versions;
CREATE TRIGGER trg_xiangwan_work_live_instance AFTER INSERT ON xiangwan_work_versions FOR EACH ROW EXECUTE FUNCTION xiangwan_require_live_instance_reference('tenant_id','instance_id');

-- Keep the existing GC function ABI so N-1 cleanup workers also protect new
-- work covers/bodies as soon as this migration commits. Only current drafts
-- and live publications retain public cover assets, not abandoned history.
CREATE OR REPLACE FUNCTION xiangwan_managed_review_image_referenced(t UUID,f TEXT)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
SELECT EXISTS (
 SELECT 1 FROM (SELECT DISTINCT ON (instance_id) draft_relation_id,published_relation_id
 FROM xiangwan_review_state_versions WHERE tenant_id=t ORDER BY instance_id,version DESC) state
 JOIN xiangwan_resource_relations r ON r.tenant_id=t AND (r.id=state.draft_relation_id OR r.id=state.published_relation_id)
 JOIN blocks b ON b.content_id=r.content_id AND b.type='image'
 WHERE b.data::text LIKE '%' || f || '%'
) OR EXISTS (
 SELECT 1 FROM xiangwan_works h
 JOIN xiangwan_work_versions c ON c.tenant_id=h.tenant_id AND c.work_id=h.work_id AND c.version=h.version AND c.deleted_at IS NULL
 LEFT JOIN xiangwan_work_versions p ON p.tenant_id=c.tenant_id AND p.work_id=c.work_id AND p.version=c.published_version
 WHERE h.tenant_id=t AND (c.cover_image_url LIKE '%'||f||'%' OR p.cover_image_url LIKE '%'||f||'%' OR EXISTS (
 SELECT 1 FROM xiangwan_resource_relations r JOIN blocks b ON b.content_id=r.content_id AND b.type='image'
 WHERE r.tenant_id=t AND (r.id=c.draft_relation_id OR r.id=c.published_relation_id) AND b.data::text LIKE '%'||f||'%'
 ))
);
$$;

-- Extend the existing publication target gate for the new instance-only kind.
CREATE OR REPLACE FUNCTION xiangwan_validate_resource_publication()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    bound_instance_id UUID;
    bound_session_id UUID;
    bound_relation_kind VARCHAR(32);
    bound_content_id UUID;
    bound_content_revision TIMESTAMPTZ;
    bound_access_policy VARCHAR(32);
    bound_target_version BIGINT;
    bound_created_by UUID;
    approval_relation_id UUID;
    approval_content_id UUID;
    approval_content_revision TIMESTAMPTZ;
    approval_decision VARCHAR(16);
    approval_recorded_at TIMESTAMPTZ;
    current_instance_status VARCHAR(24);
    current_instance_version BIGINT;
    current_session_instance_id UUID;
    current_session_status VARCHAR(24);
    current_session_version BIGINT;
    current_content_tenant_id UUID;
    current_content_principal_id UUID;
    current_content_type VARCHAR(50);
    current_content_status VARCHAR(20);
    current_content_visibility VARCHAR(20);
    current_content_revision TIMESTAMPTZ;
BEGIN
    -- Exact retries remain readable after later state changes. The unique key
    -- makes the INSERT a no-op; the application compares the stored intent.
    IF EXISTS (
        SELECT 1
        FROM xiangwan_resource_publications AS existing
        WHERE existing.tenant_id = NEW.tenant_id
          AND existing.published_by = NEW.published_by
          AND existing.idempotency_key = NEW.idempotency_key
    ) THEN
        RETURN NEW;
    END IF;

    SELECT
        relation.instance_id,
        relation.session_id,
        relation.relation_kind,
        relation.content_id,
        relation.content_revision_at,
        relation.access_policy,
        relation.expected_target_version,
        relation.created_by
    INTO
        bound_instance_id,
        bound_session_id,
        bound_relation_kind,
        bound_content_id,
        bound_content_revision,
        bound_access_policy,
        bound_target_version,
        bound_created_by
    FROM xiangwan_resource_relations AS relation
    WHERE relation.tenant_id = NEW.tenant_id
      AND relation.id = NEW.relation_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'xiangwan publication ResourceRelation is missing'
            USING ERRCODE = '23503';
    END IF;
    IF bound_content_id <> NEW.content_id
       OR bound_content_revision <> NEW.content_revision_at
       OR bound_access_policy <> NEW.access_policy
       OR bound_target_version <> NEW.expected_target_version THEN
        RAISE EXCEPTION 'xiangwan publication relation binding mismatch'
            USING ERRCODE = '23514';
    END IF;

    SELECT
        observation.relation_id,
        observation.content_id,
        observation.content_revision_at,
        observation.decision,
        observation.recorded_at
    INTO
        approval_relation_id,
        approval_content_id,
        approval_content_revision,
        approval_decision,
        approval_recorded_at
    FROM xiangwan_resource_moderation_observations AS observation
    WHERE observation.tenant_id = NEW.tenant_id
      AND observation.id = NEW.approval_observation_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'xiangwan publication moderation approval is missing'
            USING ERRCODE = '23503';
    END IF;
    IF approval_relation_id <> NEW.relation_id
       OR approval_content_id <> NEW.content_id
       OR approval_content_revision <> NEW.content_revision_at
       OR approval_decision <> 'approved'
       OR approval_recorded_at > NEW.published_at THEN
        RAISE EXCEPTION 'invalid xiangwan publication moderation approval'
            USING ERRCODE = '23514';
    END IF;

    SELECT instance.status, instance.version
    INTO current_instance_status, current_instance_version
    FROM xiangwan_activity_instances AS instance
    WHERE instance.tenant_id = NEW.tenant_id
      AND instance.id = bound_instance_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'xiangwan publication Instance is missing'
            USING ERRCODE = '23503';
    END IF;
    IF bound_relation_kind IN ('instance_review','excellent_work') THEN
        IF current_instance_version <> NEW.expected_target_version THEN
            RAISE EXCEPTION 'stale xiangwan review publication target'
                USING ERRCODE = '40001';
        END IF;
        IF current_instance_status NOT IN ('completed', 'archived') THEN
            RAISE EXCEPTION 'unsafe xiangwan review publication target'
                USING ERRCODE = '23514';
        END IF;
    ELSE
        IF current_instance_status NOT IN (
            'published', 'completed', 'archived'
        ) THEN
            RAISE EXCEPTION 'unsafe xiangwan resource publication Instance'
                USING ERRCODE = '23514';
        END IF;

        SELECT session.instance_id, session.status, session.version
        INTO current_session_instance_id,
             current_session_status,
             current_session_version
        FROM xiangwan_activity_sessions AS session
        WHERE session.tenant_id = NEW.tenant_id
          AND session.id = bound_session_id
        FOR SHARE;

        IF NOT FOUND OR current_session_instance_id <> bound_instance_id THEN
            RAISE EXCEPTION 'xiangwan publication Session hierarchy mismatch'
                USING ERRCODE = '23503';
        END IF;
        IF current_session_status NOT IN ('published', 'ended', 'archived') THEN
            RAISE EXCEPTION 'unsafe xiangwan Session resource publication'
                USING ERRCODE = '23514';
        END IF;
        IF current_session_version <> NEW.expected_target_version THEN
            RAISE EXCEPTION 'stale xiangwan Session resource publication'
                USING ERRCODE = '40001';
        END IF;
    END IF;

    SELECT
        content.tenant_id,
        content.principal_id,
        content.type,
        content.status,
        content.visibility,
        content.updated_at
    INTO
        current_content_tenant_id,
        current_content_principal_id,
        current_content_type,
        current_content_status,
        current_content_visibility,
        current_content_revision
    FROM contents AS content
    WHERE content.id = NEW.content_id
      AND content.deleted_at IS NULL
    FOR SHARE;

    IF NOT FOUND OR current_content_tenant_id <> NEW.tenant_id THEN
        RAISE EXCEPTION 'xiangwan publication Content scope mismatch'
            USING ERRCODE = '23503';
    END IF;
    IF current_content_principal_id <> bound_created_by
       OR current_content_type <> 'review'
       OR current_content_status NOT IN ('active', 'reviewing')
       OR current_content_visibility <> 'private'
       OR current_content_revision <> NEW.content_revision_at THEN
        RAISE EXCEPTION 'stale or unsafe xiangwan publication Content'
            USING ERRCODE = '40001';
    END IF;

    RETURN NEW;
END;
$$;

-- The same instance-only hierarchy is required at draft creation as at publication.
CREATE OR REPLACE FUNCTION xiangwan_validate_resource_relation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    current_instance_status VARCHAR(24);
    current_instance_version BIGINT;
    current_session_instance_id UUID;
    current_session_status VARCHAR(24);
    current_session_version BIGINT;
    current_content_tenant_id UUID;
    current_content_principal_id UUID;
    current_content_type VARCHAR(50);
    current_content_status VARCHAR(20);
    current_content_visibility VARCHAR(20);
    current_content_revision TIMESTAMPTZ;
BEGIN
    -- Exact retries read the immutable receipt even when the Content or target
    -- changed later. The unique key will turn this INSERT into a no-op and the
    -- application compares the stored intent; no current fact is re-evaluated.
    IF EXISTS (
        SELECT 1
        FROM xiangwan_resource_relations AS existing
        WHERE existing.tenant_id = NEW.tenant_id
          AND existing.created_by = NEW.created_by
          AND existing.idempotency_key = NEW.idempotency_key
    ) THEN
        RETURN NEW;
    END IF;

    SELECT instance.status, instance.version
    INTO current_instance_status, current_instance_version
    FROM xiangwan_activity_instances AS instance
    WHERE instance.tenant_id = NEW.tenant_id
      AND instance.series_id = NEW.series_id
      AND instance.id = NEW.instance_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'xiangwan ResourceRelation Instance is missing'
            USING ERRCODE = '23503';
    END IF;

    IF NEW.relation_kind IN ('instance_review','excellent_work') THEN
        IF current_instance_status NOT IN ('completed', 'archived') THEN
            RAISE EXCEPTION
                'xiangwan Instance review requires completed history'
                USING ERRCODE = '23514';
        END IF;
        IF current_instance_version <> NEW.expected_target_version THEN
            RAISE EXCEPTION 'stale xiangwan Instance review target'
                USING ERRCODE = '40001';
        END IF;
    ELSE
        IF current_instance_status NOT IN (
            'published', 'completed', 'archived'
        ) THEN
            RAISE EXCEPTION
                'xiangwan Session resources require a public history target'
                USING ERRCODE = '23514';
        END IF;

        SELECT session.instance_id, session.status, session.version
        INTO current_session_instance_id,
             current_session_status,
             current_session_version
        FROM xiangwan_activity_sessions AS session
        WHERE session.tenant_id = NEW.tenant_id
          AND session.id = NEW.session_id;

        IF NOT FOUND OR current_session_instance_id <> NEW.instance_id THEN
            RAISE EXCEPTION
                'xiangwan ResourceRelation Session hierarchy mismatch'
                USING ERRCODE = '23503';
        END IF;
        IF current_session_status NOT IN ('published', 'ended', 'archived') THEN
            RAISE EXCEPTION
                'xiangwan Session resources cannot target draft or cancelled Session'
                USING ERRCODE = '23514';
        END IF;
        IF current_session_version <> NEW.expected_target_version THEN
            RAISE EXCEPTION 'stale xiangwan Session resource target'
                USING ERRCODE = '40001';
        END IF;
    END IF;

    SELECT
        content.tenant_id,
        content.principal_id,
        content.type,
        content.status,
        content.visibility,
        content.updated_at
    INTO
        current_content_tenant_id,
        current_content_principal_id,
        current_content_type,
        current_content_status,
        current_content_visibility,
        current_content_revision
    FROM contents AS content
    WHERE content.id = NEW.content_id
      AND content.deleted_at IS NULL;

    IF NOT FOUND OR current_content_tenant_id <> NEW.tenant_id THEN
        RAISE EXCEPTION 'xiangwan ResourceRelation Content scope mismatch'
            USING ERRCODE = '23503';
    END IF;
    IF current_content_principal_id <> NEW.created_by
       OR current_content_type <> 'review'
       OR current_content_status NOT IN ('active', 'reviewing')
       OR current_content_visibility <> 'private' THEN
        RAISE EXCEPTION 'unsafe xiangwan ResourceRelation Content candidate'
            USING ERRCODE = '23514';
    END IF;
    IF current_content_revision <> NEW.content_revision_at THEN
        RAISE EXCEPTION 'stale xiangwan ResourceRelation Content revision'
            USING ERRCODE = '40001';
    END IF;

    RETURN NEW;
END;
$$;
