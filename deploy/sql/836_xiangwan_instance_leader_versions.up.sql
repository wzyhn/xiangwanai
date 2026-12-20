-- Roll forward only. Display identities are independent from benefit roles.
-- No legacy roles/users are copied, inferred, deleted or backfilled.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION xiangwan_valid_instance_leaders(value JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    item JSONB;
    seen JSONB := '{}'::jsonb;
    user_key TEXT;
BEGIN
    IF jsonb_typeof(value) IS DISTINCT FROM 'array' OR jsonb_array_length(value) > 8 THEN
        RETURN FALSE;
    END IF;
    FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
        IF jsonb_typeof(item) IS DISTINCT FROM 'object'
            OR item - ARRAY['user_id', 'role', 'description', 'tags'] <> '{}'::jsonb
            OR jsonb_typeof(item->'user_id') IS DISTINCT FROM 'string'
            OR jsonb_typeof(item->'role') IS DISTINCT FROM 'string'
            OR jsonb_typeof(item->'description') IS DISTINCT FROM 'string'
            OR item->>'role' NOT IN ('leader','host','speaker','invited_guest','partner','other')
            OR char_length(item->>'description') > 600
            OR item->>'description' <> btrim(item->>'description')
            OR regexp_replace(item->>'description', chr(10), '', 'g') ~ '[[:cntrl:]]'
            OR NOT xiangwan_valid_consumer_profile_tags(item->'tags') THEN
            RETURN FALSE;
        END IF;
        user_key := item->>'user_id';
        IF user_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            OR user_key = '00000000-0000-0000-0000-000000000000' OR seen ? user_key THEN
            RETURN FALSE;
        END IF;
        seen := seen || jsonb_build_object(user_key, TRUE);
    END LOOP;
    RETURN TRUE;
END;
$$;

CREATE TABLE IF NOT EXISTS xiangwan_instance_leader_versions (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    instance_id UUID NOT NULL,
    version BIGINT NOT NULL CHECK (version > 0),
    items JSONB NOT NULL CHECK (xiangwan_valid_instance_leaders(items)),
    created_by UUID NOT NULL REFERENCES principals(id),
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, instance_id, version),
    FOREIGN KEY (tenant_id, instance_id)
        REFERENCES xiangwan_activity_instances(tenant_id, id)
);

CREATE OR REPLACE FUNCTION xiangwan_instance_leader_versions_append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Xiangwan Instance leader history is append only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS trg_xiangwan_instance_leader_versions_append_only
    ON xiangwan_instance_leader_versions;
CREATE TRIGGER trg_xiangwan_instance_leader_versions_append_only
    BEFORE UPDATE OR DELETE ON xiangwan_instance_leader_versions
    FOR EACH ROW EXECUTE FUNCTION xiangwan_instance_leader_versions_append_only();
