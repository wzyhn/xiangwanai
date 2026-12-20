-- Roll forward only. Publication and draft revisions are immutable; restoring
-- history creates a new draft and still requires an explicit publication.
SET LOCAL lock_timeout='5s';
-- A zero epoch is only a serialization fence, never a policy or consent.
CREATE TABLE IF NOT EXISTS xiangwan_policy_epochs(
 tenant_id UUID PRIMARY KEY REFERENCES tenants(id),
 version BIGINT NOT NULL DEFAULT 0 CHECK(version>=0)
);
INSERT INTO xiangwan_policy_epochs(tenant_id,version)
 SELECT id,0 FROM tenants WHERE type='business' AND metadata @> '{"product_code":"wq-xiangwan"}'::jsonb
 ON CONFLICT(tenant_id) DO NOTHING;
CREATE OR REPLACE FUNCTION xiangwan_initialize_policy_epoch() RETURNS TRIGGER LANGUAGE plpgsql AS $$BEGIN
 IF NEW.type='business' AND NEW.metadata @> '{"product_code":"wq-xiangwan"}'::jsonb THEN
  INSERT INTO xiangwan_policy_epochs(tenant_id,version) VALUES(NEW.id,0);
 END IF;
 RETURN NEW;
END;$$;
DROP TRIGGER IF EXISTS trg_xiangwan_initialize_policy_epoch ON tenants;
CREATE TRIGGER trg_xiangwan_initialize_policy_epoch AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION xiangwan_initialize_policy_epoch();
CREATE TABLE IF NOT EXISTS xiangwan_policy_heads(
 tenant_id UUID NOT NULL REFERENCES tenants(id),
 kind TEXT NOT NULL CHECK(kind IN ('privacy','manual_contact','user_agreement','cancellation','customer_service','external_links')),
 version BIGINT NOT NULL CHECK(version>=1),
 draft_content TEXT NOT NULL CHECK(length(draft_content) BETWEEN 1 AND 4000),
 published_version TEXT,
 published_content TEXT,
 updated_by UUID NOT NULL REFERENCES principals(id),
 updated_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,kind),
 CHECK((published_version IS NULL AND published_content IS NULL) OR
 (published_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$' AND length(published_content) BETWEEN 1 AND 4000) IS TRUE)
);
CREATE TABLE IF NOT EXISTS xiangwan_policy_publications(
 tenant_id UUID NOT NULL REFERENCES tenants(id),kind TEXT NOT NULL,
 revision BIGINT NOT NULL CHECK(revision>=1),policy_version TEXT NOT NULL,
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 actor_id UUID NOT NULL REFERENCES principals(id),created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,kind,revision),UNIQUE(tenant_id,kind,policy_version)
);
CREATE TABLE IF NOT EXISTS xiangwan_policy_revisions(
 tenant_id UUID NOT NULL REFERENCES tenants(id),kind TEXT NOT NULL,
 revision BIGINT NOT NULL CHECK(revision>=1),action TEXT NOT NULL CHECK(action IN ('draft','publish','restore')),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),source_version TEXT NOT NULL,
 reason TEXT NOT NULL,actor_id UUID NOT NULL REFERENCES principals(id),created_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(tenant_id,kind,revision)
);
CREATE OR REPLACE FUNCTION xiangwan_policy_history_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$BEGIN
 RAISE EXCEPTION 'Xiangwan policy history is append only' USING ERRCODE='23514';END;$$;
DROP TRIGGER IF EXISTS trg_xiangwan_policy_publications_immutable ON xiangwan_policy_publications;
CREATE TRIGGER trg_xiangwan_policy_publications_immutable BEFORE UPDATE OR DELETE ON xiangwan_policy_publications FOR EACH ROW EXECUTE FUNCTION xiangwan_policy_history_immutable();
DROP TRIGGER IF EXISTS trg_xiangwan_policy_revisions_immutable ON xiangwan_policy_revisions;
CREATE TRIGGER trg_xiangwan_policy_revisions_immutable BEFORE UPDATE OR DELETE ON xiangwan_policy_revisions FOR EACH ROW EXECUTE FUNCTION xiangwan_policy_history_immutable();

CREATE OR REPLACE FUNCTION xiangwan_require_current_policy_consent() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE current_version TEXT; current_epoch BIGINT;
BEGIN
 IF TG_TABLE_NAME='xiangwan_people_binding_invitations' THEN
  IF NEW.invitation_status<>'accepted' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.invitation_status='accepted' THEN RETURN NEW; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('xiangwan:policies:'||NEW.tenant_id::text,0));
 -- This row exists before a tenant can capture consent. A concurrent first
 -- publication changes it, forcing an old serializable snapshot to retry.
 SELECT version INTO current_epoch FROM xiangwan_policy_epochs WHERE tenant_id=NEW.tenant_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Xiangwan policy fence is not initialized' USING ERRCODE='23514'; END IF;
 SELECT published_version INTO current_version FROM xiangwan_policy_heads WHERE tenant_id=NEW.tenant_id AND kind=TG_ARGV[0] FOR SHARE;
 IF current_version IS NOT NULL AND current_version IS DISTINCT FROM to_jsonb(NEW)->>TG_ARGV[1] THEN
  RAISE EXCEPTION 'Published policy changed; obtain new consent' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;$$;

CREATE OR REPLACE FUNCTION xiangwan_validate_policy_head() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE revision_record xiangwan_policy_revisions%ROWTYPE; publication_record xiangwan_policy_publications%ROWTYPE;
BEGIN
 SELECT * INTO revision_record FROM xiangwan_policy_revisions WHERE tenant_id=NEW.tenant_id AND kind=NEW.kind AND revision=NEW.version;
 IF NOT FOUND OR revision_record.content IS DISTINCT FROM NEW.draft_content OR revision_record.actor_id IS DISTINCT FROM NEW.updated_by OR revision_record.created_at IS DISTINCT FROM NEW.updated_at THEN
  RAISE EXCEPTION 'Policy head must match its immutable revision' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at THEN RAISE EXCEPTION 'Stale policy head' USING ERRCODE='40001'; END IF;
 ELSIF NEW.version<>1 THEN RAISE EXCEPTION 'Invalid initial policy version' USING ERRCODE='23514'; END IF;
 IF revision_record.action='publish' THEN
  SELECT * INTO publication_record FROM xiangwan_policy_publications WHERE tenant_id=NEW.tenant_id AND kind=NEW.kind AND revision=NEW.version;
  IF NOT FOUND OR publication_record.policy_version IS DISTINCT FROM NEW.published_version OR publication_record.content IS DISTINCT FROM NEW.published_content OR NEW.published_content IS DISTINCT FROM NEW.draft_content THEN RAISE EXCEPTION 'Policy publication mismatch' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='INSERT' THEN
  IF NEW.published_version IS NOT NULL THEN RAISE EXCEPTION 'Draft cannot publish a policy' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.published_version IS DISTINCT FROM OLD.published_version OR NEW.published_content IS DISTINCT FROM OLD.published_content THEN RAISE EXCEPTION 'Draft cannot replace published policy' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;$$;
DROP TRIGGER IF EXISTS trg_xiangwan_policy_head_consistency ON xiangwan_policy_heads;
CREATE CONSTRAINT TRIGGER trg_xiangwan_policy_head_consistency AFTER INSERT OR UPDATE ON xiangwan_policy_heads DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION xiangwan_validate_policy_head();
-- Check consent capture, never delayed moderation/publication of an already
-- captured immutable candidate and never historical replay reads.
DO $$DECLARE item RECORD;BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('xiangwan_registration_contact_defaults','privacy','privacy_policy_version',true),
 ('xiangwan_registration_contact_defaults','manual_contact','contact_policy_version',true),
 ('xiangwan_registration_snapshots','privacy','privacy_policy_version',false),
 ('xiangwan_registration_snapshots','manual_contact','contact_policy_version',false),
 ('xiangwan_consumer_profile_candidates','privacy','privacy_policy_version',false),
 ('xiangwan_data_rights_cases','privacy','privacy_policy_version',false),
 ('xiangwan_host_application_consents','privacy','privacy_policy_version',false)
 ,('xiangwan_people_binding_invitations','privacy','consent_policy_version',true)
 ) AS v(relation,kind,column_name,check_updates) LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I','trg_xiangwan_current_policy_'||item.kind,item.relation);
  EXECUTE format('CREATE TRIGGER %I BEFORE INSERT %s ON %I FOR EACH ROW EXECUTE FUNCTION xiangwan_require_current_policy_consent(%L,%L)',
   'trg_xiangwan_current_policy_'||item.kind,CASE WHEN item.check_updates THEN 'OR UPDATE' ELSE '' END,item.relation,item.kind,item.column_name);
 END LOOP;
END;$$;
