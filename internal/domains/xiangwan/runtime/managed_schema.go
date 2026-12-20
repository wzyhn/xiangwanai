package xiangwanruntime

import (
	"context"
	"database/sql"
	"github.com/google/uuid"
)

// Readiness reports the actual schema and least required table privileges;
// it never installs migrations or infers readiness from a build version.
func managedSchemaReady(db *sql.DB, tenant uuid.UUID) func(context.Context) error {
	return func(ctx context.Context) error {
		var ready bool
		err := db.QueryRowContext(ctx, `WITH required(name,need_insert) AS(VALUES
  ('xiangwan_presentation_roles',true),('xiangwan_policy_heads',true),
  ('xiangwan_policy_epochs',false),
  ('xiangwan_policy_publications',true),('xiangwan_policy_revisions',true),
  ('xiangwan_works',true),('xiangwan_work_versions',true),
  ('files',false),('xiangwan_review_media_uploads',true),('xiangwan_media_safety_reviews',true),('xiangwan_refund_funding_proofs',true),('xiangwan_refund_coupon_jobs',true)),
  objects AS(SELECT name,need_insert,to_regclass('public.'||name) id FROM required)
  SELECT coalesce(bool_and(id IS NOT NULL AND has_table_privilege(current_user,id,'SELECT') AND (NOT need_insert OR has_table_privilege(current_user,id,'INSERT'))),false)
  AND (SELECT count(*)=3 FROM pg_attribute WHERE attrelid=to_regclass('public.xiangwan_activity_instances') AND attname IN ('deleted_at','deleted_by','deletion_reason') AND NOT attisdropped)
  AND to_regprocedure('public.xiangwan_require_current_policy_consent()') IS NOT NULL
  AND to_regprocedure('public.xiangwan_require_live_instance_reference()') IS NOT NULL
  AND EXISTS(SELECT 1 FROM xiangwan_policy_epochs WHERE tenant_id=$1)
  AND NOT EXISTS(SELECT 1 FROM (VALUES
    ('xiangwan_refund_coupon_jobs','attempt_count'),('xiangwan_refund_coupon_jobs','next_attempt_at'),
    ('xiangwan_refund_coupon_jobs','updated_at'),('xiangwan_refund_coupon_jobs','completed_at'),
    ('xiangwan_policy_epochs','version'),('xiangwan_works','version'),
    ('xiangwan_review_media_uploads','confirmed_at'),
    ('files','status'),('files','delete_after'),('files','metadata'),
    ('xiangwan_policy_heads','version'),('xiangwan_policy_heads','draft_content'),
    ('xiangwan_policy_heads','published_version'),('xiangwan_policy_heads','published_content'),
    ('xiangwan_policy_heads','updated_by'),('xiangwan_policy_heads','updated_at'),
    ('xiangwan_presentation_roles','name'),('xiangwan_presentation_roles','active'),
    ('xiangwan_presentation_roles','version'),('xiangwan_presentation_roles','deleted_at'),
    ('xiangwan_presentation_roles','updated_at'),('xiangwan_activity_instances','deleted_at'),
    ('xiangwan_activity_instances','deleted_by'),('xiangwan_activity_instances','deletion_reason')
  ) privileges(table_name,column_name)
  WHERE NOT has_column_privilege(current_user,'public.'||table_name,column_name,'UPDATE'))
  AND NOT EXISTS(SELECT 1 FROM (VALUES('id'),('principal_id'),('filename'),('mime'),('size'),('file_key'),('cdn_url'),('status'),('created_at'),('metadata'),('delete_after')) file_insert(column_name)
    WHERE NOT has_column_privilege(current_user,'public.files',column_name,'INSERT'))
  FROM objects`, tenant).Scan(&ready)
		if err != nil {
			return err
		}
		if !ready {
			return ErrInvalidRuntimeServer
		}
		return nil
	}
}
