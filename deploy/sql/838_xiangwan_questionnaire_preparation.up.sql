-- Roll forward; preserve every existing questionnaire and registration snapshot.
SET LOCAL lock_timeout = '5s';
ALTER TABLE xiangwan_instance_questionnaires ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE xiangwan_instance_questionnaires ADD COLUMN retained_questionnaire_version_id UUID REFERENCES xiangwan_questionnaire_versions(questionnaire_version_id);
ALTER TABLE xiangwan_instance_questionnaires ADD COLUMN scope TEXT NOT NULL DEFAULT 'instance' CHECK(scope IN ('instance','series'));
ALTER TABLE xiangwan_instance_questionnaires ADD COLUMN series_definition_id UUID REFERENCES xiangwan_questionnaire_versions(questionnaire_version_id);
ALTER TABLE xiangwan_instance_questionnaires ALTER COLUMN questionnaire_version_id DROP NOT NULL;
ALTER TABLE xiangwan_instance_questionnaires ADD CONSTRAINT xw_questionnaire_enabled_definition CHECK (enabled = (questionnaire_version_id IS NOT NULL));
ALTER TABLE xiangwan_instance_questionnaires ADD CONSTRAINT xw_questionnaire_series_definition CHECK (NOT enabled OR scope <> 'series' OR series_definition_id IS NOT NULL);

CREATE TABLE xiangwan_series_questionnaire_defaults (
 tenant_id UUID NOT NULL,
 series_id UUID NOT NULL,
 version BIGINT NOT NULL CHECK(version>0),
 enabled BOOLEAN NOT NULL,
 source_instance_id UUID NOT NULL,
 questionnaire_version_id UUID,
 retained_questionnaire_version_id UUID REFERENCES xiangwan_questionnaire_versions(questionnaire_version_id),
 created_by UUID NOT NULL REFERENCES principals(id),
 created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,series_id,version),
 FOREIGN KEY(tenant_id,series_id) REFERENCES xiangwan_activity_series(tenant_id,id),
 FOREIGN KEY(tenant_id,source_instance_id,questionnaire_version_id) REFERENCES xiangwan_questionnaire_versions(tenant_id,instance_id,questionnaire_version_id),
 CHECK(NOT enabled OR questionnaire_version_id IS NOT NULL)
);
CREATE TRIGGER trg_xw_series_questionnaire_append_only BEFORE UPDATE OR DELETE ON xiangwan_series_questionnaire_defaults FOR EACH ROW EXECUTE FUNCTION xiangwan_reject_questionnaire_assignment_mutation();

CREATE TABLE xiangwan_questionnaire_responses (
 id UUID PRIMARY KEY,
 tenant_id UUID NOT NULL,
 principal_id UUID NOT NULL REFERENCES principals(id),
 series_id UUID NOT NULL,
 instance_id UUID NOT NULL,
 questionnaire_version_id UUID NOT NULL,
 series_definition_id UUID REFERENCES xiangwan_questionnaire_versions(questionnaire_version_id),
 scope TEXT NOT NULL CHECK(scope IN ('instance','series')),
 answers JSONB NOT NULL CHECK(jsonb_typeof(answers)='object'),
 operation_id UUID NOT NULL,
 request_digest TEXT NOT NULL CHECK(request_digest ~ '^[0-9a-f]{64}$'),
 created_at TIMESTAMPTZ NOT NULL,
 UNIQUE(tenant_id,principal_id,operation_id),
 FOREIGN KEY(tenant_id,series_id,instance_id) REFERENCES xiangwan_activity_instances(tenant_id,series_id,id),
 FOREIGN KEY(tenant_id,instance_id,questionnaire_version_id) REFERENCES xiangwan_questionnaire_versions(tenant_id,instance_id,questionnaire_version_id),
 CHECK(scope <> 'series' OR series_definition_id IS NOT NULL)
);
CREATE INDEX idx_xw_questionnaire_response_owner ON xiangwan_questionnaire_responses(tenant_id,principal_id,series_id,created_at DESC,id DESC);
CREATE TRIGGER trg_xw_questionnaire_response_append_only BEFORE UPDATE OR DELETE ON xiangwan_questionnaire_responses FOR EACH ROW EXECUTE FUNCTION xiangwan_reject_registration_submission_mutation();

-- Disabled markers are append-only assignments; retained definitions stay immutable.
CREATE OR REPLACE FUNCTION xiangwan_validate_questionnaire_assignment()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE field_count INTEGER;
BEGIN
 IF NOT NEW.enabled AND NEW.questionnaire_version_id IS NULL THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM xiangwan_questionnaire_versions v WHERE v.tenant_id=NEW.tenant_id AND v.instance_id=NEW.instance_id AND v.questionnaire_version_id=NEW.questionnaire_version_id AND v.status='published' AND v.published_at<=NEW.assigned_at) THEN
  RAISE EXCEPTION 'Xiangwan questionnaire assignment requires a published version' USING ERRCODE='23514';
 END IF;
 SELECT COUNT(*) INTO field_count FROM xiangwan_questionnaire_fields WHERE questionnaire_version_id=NEW.questionnaire_version_id;
 IF field_count NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Xiangwan questionnaire assignment requires 1 to 100 fields' USING ERRCODE='23514'; END IF;
 IF NEW.scope='series' AND NEW.enabled AND NOT EXISTS(SELECT 1 FROM xiangwan_questionnaire_versions v JOIN xiangwan_activity_instances source ON source.tenant_id=v.tenant_id AND source.id=v.instance_id JOIN xiangwan_activity_instances target ON target.tenant_id=source.tenant_id AND target.series_id=source.series_id WHERE target.tenant_id=NEW.tenant_id AND target.id=NEW.instance_id AND v.questionnaire_version_id=NEW.series_definition_id) THEN
  RAISE EXCEPTION 'Xiangwan questionnaire definition must belong to the same series' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
