-- Roll forward only. Tombstones retain issue numbers, receipts and history.
SET LOCAL lock_timeout = '5s';
ALTER TABLE xiangwan_activity_instances
 ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES principals(id),
 ADD COLUMN IF NOT EXISTS deletion_reason TEXT;
ALTER TABLE xiangwan_activity_instances DROP CONSTRAINT IF EXISTS xiangwan_draft_deletion_shape;
ALTER TABLE xiangwan_activity_instances ADD CONSTRAINT xiangwan_draft_deletion_shape CHECK((
 (deleted_at IS NULL AND deleted_by IS NULL AND deletion_reason IS NULL) OR
 (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND length(deletion_reason) BETWEEN 1 AND 500 AND status='draft' AND publication_version=0 AND published_at IS NULL)
) IS TRUE);
CREATE OR REPLACE FUNCTION xiangwan_deleted_draft_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Use audited draft tombstone command' USING ERRCODE='23514'; END IF;
 IF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;$$;
DROP TRIGGER IF EXISTS trg_xiangwan_deleted_draft_immutable ON xiangwan_activity_instances;
CREATE TRIGGER trg_xiangwan_deleted_draft_immutable BEFORE UPDATE OR DELETE ON xiangwan_activity_instances FOR EACH ROW EXECUTE FUNCTION xiangwan_deleted_draft_immutable();

-- Narrow FK insert/retarget fence. Ordinary child status updates never acquire
-- a new parent lock, preserving the existing financial lock ordering.
CREATE OR REPLACE FUNCTION xiangwan_require_live_instance_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tenant_key UUID; instance_key UUID; tombstone TIMESTAMPTZ;
BEGIN
 IF TG_OP='UPDATE' AND to_jsonb(OLD)->TG_ARGV[0] IS NOT DISTINCT FROM to_jsonb(NEW)->TG_ARGV[0]
 AND to_jsonb(OLD)->TG_ARGV[1] IS NOT DISTINCT FROM to_jsonb(NEW)->TG_ARGV[1] THEN
  SELECT deleted_at INTO tombstone FROM xiangwan_activity_instances WHERE tenant_id=(to_jsonb(NEW)->>TG_ARGV[0])::UUID AND id=(to_jsonb(NEW)->>TG_ARGV[1])::UUID;
  IF tombstone IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft is immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 tenant_key:=(to_jsonb(NEW)->>TG_ARGV[0])::UUID; instance_key:=(to_jsonb(NEW)->>TG_ARGV[1])::UUID;
 IF tenant_key IS NULL OR instance_key IS NULL THEN RETURN NEW; END IF;
 SELECT deleted_at INTO tombstone FROM xiangwan_activity_instances WHERE tenant_id=tenant_key AND id=instance_key FOR KEY SHARE;
 IF tombstone IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft cannot receive references' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;$$;
DO $$DECLARE item RECORD; BEGIN
 FOR item IN SELECT c.conrelid::regclass relation,c.oid,ta.attname tenant_column,ia.attname instance_column
 FROM pg_constraint c
 JOIN LATERAL generate_subscripts(c.confkey,1) ti ON true
 JOIN pg_attribute t ON t.attrelid=c.confrelid AND t.attnum=c.confkey[ti] AND t.attname='tenant_id'
 JOIN pg_attribute ta ON ta.attrelid=c.conrelid AND ta.attnum=c.conkey[ti]
 JOIN LATERAL generate_subscripts(c.confkey,1) ii ON true
 JOIN pg_attribute i ON i.attrelid=c.confrelid AND i.attnum=c.confkey[ii] AND i.attname='id'
 JOIN pg_attribute ia ON ia.attrelid=c.conrelid AND ia.attnum=c.conkey[ii]
 WHERE c.contype='f' AND c.confrelid='xiangwan_activity_instances'::regclass
 LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s','trg_xiangwan_live_instance_'||item.oid,item.relation);
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OF %I,%I ON %s FOR EACH ROW EXECUTE FUNCTION xiangwan_require_live_instance_reference(%L,%L)',
  'trg_xiangwan_live_instance_'||item.oid,item.tenant_column,item.instance_column,item.relation,item.tenant_column,item.instance_column);
 END LOOP;
END;$$;
