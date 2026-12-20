-- Run with psql -v ON_ERROR_STOP=1 -v worker_role=<fresh restricted role> -f ...
-- The role must already exist in this independent customer database and have
-- CONNECT. This file neither creates a login/password nor changes the schema.
-- Use a new NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS role
-- with no inherited roles/previous grants; this additive file cannot revoke them.
-- Row locks require UPDATE privilege in PostgreSQL. Authority lock columns
-- below are guarded by existing triggers. principals.updated_at is a genuine
-- metadata write permission, not a read-only lock capability. There is no RLS
-- tenant boundary here: use only the independent, single-customer database.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"worker_role";
GRANT SELECT (id,type,metadata) ON public.tenants TO :"worker_role";
GRANT SELECT (singleton_id,scope_key,tenant_id,active_generation_id,write_epoch,bootstrap_completed_at), UPDATE(singleton_id)
  ON public.xiangwan_runtime_generations TO :"worker_role";
GRANT SELECT (id,status,deleted_at,primary_tenant_id), UPDATE(updated_at) ON public.principals TO :"worker_role";
GRANT SELECT (id,tenant_id,principal_id,link_status), UPDATE(tenant_id) ON public.xiangwan_admin_identity_links TO :"worker_role";
GRANT SELECT (id,tenant_id,principal_id,domain_code,grant_status,capability,scope_type,scope_id), UPDATE(tenant_id)
  ON public.xiangwan_admin_grants TO :"worker_role";
GRANT SELECT (id,tenant_id,instance_id,actor_id,identity_link_id,expected_instance_version,scheduled_at,next_attempt_at,status,
  attempt_count,lease_token,lease_expires_at,last_error,completed_at,version,updated_at),
  UPDATE(status,lease_token,lease_expires_at,attempt_count,version,updated_at,completed_at,next_attempt_at,last_error)
  ON public.xiangwan_scheduled_publications TO :"worker_role";
GRANT SELECT (tenant_id,id,status,successful_published_instance_count,is_recurring,version),
  UPDATE(status,successful_published_instance_count,is_recurring,current_public_instance_id,updated_at,version)
  ON public.xiangwan_activity_series TO :"worker_role";
GRANT SELECT (id,tenant_id,series_id,issue_no,title,status,activity_type,quick_tag_codes,cover_image_url,group_join_image_url,detail_blocks,
  publication_version,presentation_revision,scheduled_at,published_at,completed_at,version,created_at,updated_at,deleted_at),
  UPDATE(status,activity_type,quick_tag_codes,publication_version,published_at,updated_at,version)
  ON public.xiangwan_activity_instances TO :"worker_role";
GRANT SELECT (id,tenant_id,instance_id,title,status,registration_start_at,registration_end_at,session_start_at,session_end_at,
  capacity,group_minimum,low_stock_threshold,price_cents,delivery_mode,area_code,venue_name,address,longitude,latitude,
  online_participation_mode,online_participation_compliant,confirmed_registration_count,active_hold_count,sort_order,published_at,version,created_at,updated_at),
  UPDATE(title,registration_start_at,registration_end_at,session_start_at,session_end_at,capacity,group_minimum,low_stock_threshold,
  price_cents,delivery_mode,area_code,venue_name,address,longitude,latitude,online_participation_mode,online_participation_compliant,
  status,published_at,updated_at,version) ON public.xiangwan_activity_sessions TO :"worker_role";
GRANT SELECT (tenant_id,current_publication_version,lifecycle_status) ON public.xiangwan_brand_profiles TO :"worker_role";
GRANT SELECT (tenant_id,publication_version,quick_tags) ON public.xiangwan_brand_profile_publications TO :"worker_role";
GRANT SELECT (tenant_id,instance_id,questionnaire_version_id,assignment_version) ON public.xiangwan_instance_questionnaires TO :"worker_role";
GRANT SELECT (tenant_id,instance_id,questionnaire_version_id,status) ON public.xiangwan_questionnaire_versions TO :"worker_role";
GRANT SELECT (questionnaire_version_id) ON public.xiangwan_questionnaire_fields TO :"worker_role";
GRANT SELECT (tenant_id,instance_id,role_status,principal_id) ON public.xiangwan_instance_role_bindings TO :"worker_role";
GRANT SELECT (tenant_id,principal_id,people_profile_id,binding_status) ON public.xiangwan_people_bindings TO :"worker_role";
GRANT SELECT (tenant_id,id,profile_status,moderation_status) ON public.xiangwan_people_profiles TO :"worker_role";
GRANT SELECT (tenant_id,instance_id,id) ON public.xiangwan_resource_relations TO :"worker_role";
GRANT SELECT (tenant_id,relation_id) ON public.xiangwan_resource_publications TO :"worker_role";
GRANT SELECT (tenant_id,actor_id,operation_id,operation_kind,request_digest,result),
  INSERT(tenant_id,actor_id,operation_id,operation_kind,request_digest,result,created_at), UPDATE(operation_id)
  ON public.xiangwan_admin_operations TO :"worker_role";
GRANT SELECT(id), INSERT(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at)
  ON public.xiangwan_admin_audit_events TO :"worker_role";
GRANT SELECT(id,tenant_id,series_id,instance_id,publication_version,session_count,candidate_digest,published_by,published_at,created_at),
  INSERT(id,tenant_id,series_id,instance_id,publication_version,session_count,candidate_digest,published_by,published_at)
  ON public.xiangwan_publication_events TO :"worker_role";
-- Publication triggers also observe cancellation/checkin facts; no grants for
-- registration, payment, coupon or identity writes are needed by this path.
GRANT SELECT(tenant_id,session_id,id,checkin_status,version,revoked_at,instance_id) ON public.xiangwan_checkins TO :"worker_role";
GRANT SELECT(tenant_id,checkin_id,event_type,resulting_checkin_version,occurred_at,id) ON public.xiangwan_checkin_events TO :"worker_role";
GRANT SELECT(tenant_id,checkin_id,checkin_event_id) ON public.xiangwan_checkin_correction_outbox TO :"worker_role";
GRANT SELECT(tenant_id,instance_id,resulting_instance_version,cancelled_at) ON public.xiangwan_instance_cancellation_receipts TO :"worker_role";
-- Publishing invokes the activity-type materialization/locking trigger.
GRANT SELECT(tenant_id,code,deleted_at), INSERT(tenant_id,code,name), UPDATE(updated_at)
  ON public.xiangwan_activity_types TO :"worker_role";
COMMIT;
