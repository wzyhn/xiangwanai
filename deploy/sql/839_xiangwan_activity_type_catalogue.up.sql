-- Roll-forward only. Stable custom codes fit existing VARCHAR(32) fields.
-- No historical activities or coupon facts are rewritten.
CREATE TABLE IF NOT EXISTS xiangwan_activity_types (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    code VARCHAR(32) NOT NULL,
    name VARCHAR(40) NOT NULL CHECK (name = BTRIM(name) AND name <> ''),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, code),
    CHECK (code IN ('ai_roundtable','special_event','course','competition','custom') OR code ~ '^[0-9a-f]{32}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS xw_activity_types_active_name_key
    ON xiangwan_activity_types (tenant_id, LOWER(name)) WHERE deleted_at IS NULL;

ALTER TABLE xiangwan_activity_series
    DROP CONSTRAINT IF EXISTS xiangwan_activity_series_activity_type_check,
    ADD CONSTRAINT xiangwan_activity_series_activity_type_check
    CHECK (activity_type IS NULL OR activity_type IN ('ai_roundtable','special_event','course','competition','custom') OR activity_type ~ '^[0-9a-f]{32}$');
ALTER TABLE xiangwan_activity_instances
    DROP CONSTRAINT IF EXISTS xiangwan_activity_instances_activity_type_check,
    ADD CONSTRAINT xiangwan_activity_instances_activity_type_check
    CHECK (activity_type IS NULL OR activity_type IN ('ai_roundtable','special_event','course','competition','custom') OR activity_type ~ '^[0-9a-f]{32}$');
ALTER TABLE xiangwan_coupons
    DROP CONSTRAINT IF EXISTS xw_coupons_scope_check,
    ADD CONSTRAINT xw_coupons_scope_check CHECK (
      (scope_type='activity_type' AND scope_activity_type IS NOT NULL
       AND (scope_activity_type IN ('ai_roundtable','special_event','course','competition','custom') OR scope_activity_type ~ '^[0-9a-f]{32}$')
       AND scope_series_id IS NULL)
      OR (scope_type='series' AND scope_activity_type IS NULL AND scope_series_id IS NOT NULL)
    );

-- All reference writers, including coupon grants, take the same fence as
-- catalogue removal. Default codes are available until explicitly deleted.
CREATE OR REPLACE FUNCTION xiangwan_check_activity_type_reference()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    selected_code TEXT;
    stored_deleted_at TIMESTAMPTZ;
    stored_exists BOOLEAN;
BEGIN
    IF TG_TABLE_NAME IN ('xiangwan_coupons','xiangwan_coupon_grant_policy_versions') THEN
        selected_code := NEW.scope_activity_type;
    ELSE
        selected_code := NEW.activity_type;
    END IF;
    IF selected_code IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('xiangwan:activity-types:' || NEW.tenant_id::TEXT,0));
    -- Materialize a selected default so row locking also protects writers
    -- whose Serializable snapshot predates a concurrent default deletion.
    INSERT INTO xiangwan_activity_types(tenant_id,code,name)
      SELECT NEW.tenant_id,selected_code,name FROM (VALUES
        ('ai_roundtable','AI 圆桌派'),('special_event','专题活动'),
        ('course','课程'),('competition','赛事'),('custom','自定义活动')
      ) AS defaults(code,name) WHERE defaults.code=selected_code
      ON CONFLICT(tenant_id,code) DO NOTHING;
    SELECT deleted_at INTO stored_deleted_at FROM xiangwan_activity_types
      WHERE tenant_id=NEW.tenant_id AND code=selected_code FOR SHARE;
    stored_exists := FOUND;
    IF (stored_exists AND stored_deleted_at IS NOT NULL)
       OR (NOT stored_exists AND selected_code NOT IN ('ai_roundtable','special_event','course','competition','custom')) THEN
        RAISE EXCEPTION 'activity type unavailable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS xw_series_type_reference ON xiangwan_activity_series;
CREATE TRIGGER xw_series_type_reference BEFORE INSERT OR UPDATE OF activity_type ON xiangwan_activity_series
    FOR EACH ROW EXECUTE FUNCTION xiangwan_check_activity_type_reference();
DROP TRIGGER IF EXISTS xw_instance_type_reference ON xiangwan_activity_instances;
CREATE TRIGGER xw_instance_type_reference BEFORE INSERT OR UPDATE OF activity_type ON xiangwan_activity_instances
    FOR EACH ROW EXECUTE FUNCTION xiangwan_check_activity_type_reference();
DROP TRIGGER IF EXISTS xw_coupon_type_reference ON xiangwan_coupons;
CREATE TRIGGER xw_coupon_type_reference BEFORE INSERT OR UPDATE OF scope_activity_type ON xiangwan_coupons
    FOR EACH ROW EXECUTE FUNCTION xiangwan_check_activity_type_reference();
DROP TRIGGER IF EXISTS xw_coupon_policy_type_reference ON xiangwan_coupon_grant_policy_versions;
CREATE TRIGGER xw_coupon_policy_type_reference BEFORE INSERT ON xiangwan_coupon_grant_policy_versions
    FOR EACH ROW EXECUTE FUNCTION xiangwan_check_activity_type_reference();

ALTER TABLE xiangwan_coupon_grant_policy_versions
 DROP CONSTRAINT IF EXISTS xw_coupon_grant_policy_shape_check,
 ADD CONSTRAINT xw_coupon_grant_policy_shape_check CHECK (
   (enabled AND face_value_cents IS NOT NULL AND face_value_cents > 0
    AND validity_seconds IS NOT NULL AND validity_seconds BETWEEN 1 AND 158112000
    AND minimum_order_cents IS NOT NULL AND minimum_order_cents >= 0 AND scope_type IS NOT NULL
    AND ((scope_type='activity_type' AND scope_activity_type IS NOT NULL
          AND (scope_activity_type IN ('ai_roundtable','special_event','course','competition','custom') OR scope_activity_type ~ '^[0-9a-f]{32}$')
          AND scope_series_id IS NULL)
         OR (scope_type='series' AND scope_activity_type IS NULL AND scope_series_id IS NOT NULL)))
   OR (NOT enabled AND face_value_cents IS NULL AND validity_seconds IS NULL AND scope_type IS NULL
       AND scope_activity_type IS NULL AND scope_series_id IS NULL AND minimum_order_cents IS NULL)
 );
