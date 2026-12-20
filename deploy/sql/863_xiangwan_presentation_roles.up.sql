-- Roll forward only. These labels never grant permissions or coupons.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS xiangwan_presentation_roles (
 tenant_id UUID NOT NULL REFERENCES tenants(id),
 code TEXT NOT NULL CHECK(code IN ('leader','host','speaker','invited_guest','partner','other') OR code ~ '^custom_[0-9a-f]{32}$'),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 40 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
 active BOOLEAN NOT NULL,
 version BIGINT NOT NULL CHECK(version>=1),
 deleted_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,code),
 CHECK(deleted_at IS NULL OR NOT active)
);
CREATE UNIQUE INDEX IF NOT EXISTS xiangwan_presentation_roles_name ON xiangwan_presentation_roles(tenant_id,lower(name)) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION xiangwan_valid_instance_leaders(value JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE item JSONB; seen JSONB := '{}'::jsonb; user_key TEXT;
BEGIN
 IF jsonb_typeof(value) IS DISTINCT FROM 'array' OR jsonb_array_length(value)>8 THEN RETURN FALSE; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object'
   OR item-ARRAY['user_id','role','role_name','description','tags']<>'{}'::jsonb
   OR jsonb_typeof(item->'user_id') IS DISTINCT FROM 'string'
   OR jsonb_typeof(item->'role') IS DISTINCT FROM 'string'
   OR jsonb_typeof(item->'description') IS DISTINCT FROM 'string'
   OR NOT(item->>'role' IN ('leader','host','speaker','invited_guest','partner','other') OR item->>'role' ~ '^custom_[0-9a-f]{32}$')
   OR char_length(item->>'description')>600 OR item->>'description'<>btrim(item->>'description')
   OR regexp_replace(item->>'description',chr(10),'','g') ~ '[[:cntrl:]]'
   OR NOT xiangwan_valid_consumer_profile_tags(item->'tags') THEN RETURN FALSE; END IF;
  IF item ? 'role_name' THEN
   IF jsonb_typeof(item->'role_name') IS DISTINCT FROM 'string' OR length(item->>'role_name') NOT BETWEEN 1 AND 40
    OR item->>'role_name'<>btrim(item->>'role_name') OR item->>'role_name' ~ '[[:cntrl:]]' THEN RETURN FALSE; END IF;
  ELSIF item->>'role' ~ '^custom_' THEN RETURN FALSE; END IF;
  user_key:=item->>'user_id';
  IF user_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR user_key='00000000-0000-0000-0000-000000000000' OR seen ? user_key THEN RETURN FALSE; END IF;
  seen:=seen||jsonb_build_object(user_key,TRUE);
 END LOOP;
 RETURN TRUE;
END;$$;
