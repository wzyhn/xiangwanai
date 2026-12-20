-- Additive supplement for the existing customer media-cleanup login, after
-- migration 866 and BEFORE starting cleanup workers. No login/schema changes.
-- The retained GC function reads only current work heads and exact versions.
BEGIN;
GRANT SELECT(tenant_id,work_id,version) ON public.xiangwan_works TO :"worker_role";
GRANT SELECT(tenant_id,work_id,version,deleted_at,cover_image_url,draft_relation_id,published_relation_id,published_version)
  ON public.xiangwan_work_versions TO :"worker_role";
COMMIT;
