-- Roll forward only. Do not infer notice ownership from a body heading.
-- Existing detail blocks remain intact until an explicit, audited conversion.
ALTER TABLE xiangwan_activity_instances
 ADD COLUMN IF NOT EXISTS registration_settings JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE xiangwan_activity_instances DROP CONSTRAINT IF EXISTS xiangwan_registration_settings_check;
ALTER TABLE xiangwan_activity_instances ADD CONSTRAINT xiangwan_registration_settings_check CHECK (
 registration_settings='{}'::JSONB OR (
  jsonb_typeof(registration_settings)='object'
  AND jsonb_typeof(registration_settings->'notice_text')='string'
  AND length(registration_settings->>'notice_text')<=4000
  AND jsonb_typeof(registration_settings->'notice_version')='number'
  AND (registration_settings->>'notice_version')::BIGINT>=1
  AND jsonb_typeof(registration_settings->'group_join_enabled')='boolean'
  AND jsonb_typeof(registration_settings->'group_join_hint')='string'
  AND length(registration_settings->>'group_join_hint')<=500
 ) IS TRUE
);

CREATE TABLE IF NOT EXISTS xiangwan_registration_notice_versions (
 tenant_id UUID NOT NULL,
 instance_id UUID NOT NULL,
 version BIGINT NOT NULL CHECK(version>=1),
 notice_text TEXT NOT NULL CHECK(length(notice_text)<=4000),
 previous_detail_blocks JSONB NOT NULL,
 actor_id UUID NOT NULL,
 created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,instance_id,version),
 FOREIGN KEY(tenant_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS xiangwan_registration_notice_consents (
 tenant_id UUID NOT NULL,
 registration_id UUID NOT NULL,
 instance_id UUID NOT NULL,
 principal_id UUID NOT NULL,
 notice_version BIGINT NOT NULL CHECK(notice_version>=0),
 notice_text TEXT NOT NULL CHECK(length(notice_text) BETWEEN 1 AND 4000),
 agreed_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,registration_id),
 FOREIGN KEY(tenant_id,registration_id) REFERENCES xiangwan_registrations(tenant_id,id),
 FOREIGN KEY(tenant_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,id)
);
CREATE OR REPLACE FUNCTION xiangwan_notice_history_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Xiangwan registration notice evidence is immutable'; END;
$$;
DROP TRIGGER IF EXISTS xiangwan_notice_versions_immutable ON xiangwan_registration_notice_versions;
CREATE TRIGGER xiangwan_notice_versions_immutable BEFORE UPDATE OR DELETE ON xiangwan_registration_notice_versions
 FOR EACH ROW EXECUTE FUNCTION xiangwan_notice_history_immutable();
DROP TRIGGER IF EXISTS xiangwan_notice_consents_immutable ON xiangwan_registration_notice_consents;
CREATE TRIGGER xiangwan_notice_consents_immutable BEFORE UPDATE OR DELETE ON xiangwan_registration_notice_consents
 FOR EACH ROW EXECUTE FUNCTION xiangwan_notice_history_immutable();

CREATE TABLE IF NOT EXISTS xiangwan_session_corrections (
 tenant_id UUID NOT NULL,
 session_id UUID NOT NULL,
 operation_id UUID NOT NULL,
 actor_id UUID NOT NULL,
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 before_snapshot JSONB NOT NULL,
 after_snapshot JSONB NOT NULL,
 affected_registration_count BIGINT NOT NULL CHECK(affected_registration_count=0),
 affected_order_count BIGINT NOT NULL CHECK(affected_order_count=0),
 created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,operation_id),
 FOREIGN KEY(tenant_id,session_id) REFERENCES xiangwan_activity_sessions(tenant_id,id)
);
DROP TRIGGER IF EXISTS xiangwan_session_corrections_immutable ON xiangwan_session_corrections;
CREATE TRIGGER xiangwan_session_corrections_immutable BEFORE UPDATE OR DELETE ON xiangwan_session_corrections
 FOR EACH ROW EXECUTE FUNCTION xiangwan_notice_history_immutable();

CREATE OR REPLACE FUNCTION xiangwan_validate_notice_setting_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE old_version BIGINT; new_version BIGINT; expected_text TEXT;
BEGIN
 old_version:=COALESCE((OLD.registration_settings->>'notice_version')::BIGINT,0);
 new_version:=COALESCE((NEW.registration_settings->>'notice_version')::BIGINT,0);
 IF NEW.registration_settings=OLD.registration_settings THEN RETURN NEW; END IF;
 IF new_version<1 OR (old_version>0 AND NEW.registration_settings->>'notice_text'=OLD.registration_settings->>'notice_text' AND new_version<>old_version)
    OR ((old_version=0 OR NEW.registration_settings->>'notice_text' IS DISTINCT FROM OLD.registration_settings->>'notice_text') AND new_version<>old_version+1) THEN
  RAISE EXCEPTION 'invalid Xiangwan registration notice version';
 END IF;
 expected_text:=COALESCE(NULLIF(NEW.registration_settings->>'notice_text',''),'请确认活动时间、地点与报名信息，按时到场并遵守活动安排。取消及退款按已公布的取消政策执行。');
 IF NOT EXISTS(SELECT 1 FROM xiangwan_registration_notice_versions WHERE tenant_id=NEW.tenant_id AND instance_id=NEW.id AND version=new_version AND notice_text=expected_text) THEN
  RAISE EXCEPTION 'missing immutable Xiangwan registration notice version';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS xiangwan_registration_settings_version_guard ON xiangwan_activity_instances;
CREATE TRIGGER xiangwan_registration_settings_version_guard BEFORE UPDATE OF registration_settings ON xiangwan_activity_instances
 FOR EACH ROW EXECUTE FUNCTION xiangwan_validate_notice_setting_version();

CREATE OR REPLACE FUNCTION xiangwan_validate_notice_consent_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM xiangwan_registrations WHERE tenant_id=NEW.tenant_id AND id=NEW.registration_id AND instance_id=NEW.instance_id AND principal_id=NEW.principal_id) THEN
  RAISE EXCEPTION 'invalid Xiangwan notice consent owner';
 END IF;
 IF NEW.notice_version>0 AND NOT EXISTS(SELECT 1 FROM xiangwan_registration_notice_versions WHERE tenant_id=NEW.tenant_id AND instance_id=NEW.instance_id AND version=NEW.notice_version AND notice_text=NEW.notice_text) THEN
  RAISE EXCEPTION 'invalid Xiangwan notice consent snapshot';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS xiangwan_notice_consent_owner_guard ON xiangwan_registration_notice_consents;
CREATE TRIGGER xiangwan_notice_consent_owner_guard BEFORE INSERT ON xiangwan_registration_notice_consents
 FOR EACH ROW EXECUTE FUNCTION xiangwan_validate_notice_consent_owner();
