-- psql -v ON_ERROR_STOP=1 -v api_role=<fresh restricted login> -f ...
-- For the independent single-customer Xiangwan database after migrations only.
-- The database administrator first creates a NOSUPERUSER NOCREATEDB
-- NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT login with CONNECT, no
-- memberships, owned objects or previous grants. This additive asset cannot
-- remove old privileges. It creates no role, password, schema or business seed.
-- Explicit objects/columns only: no privileges on future tables or sequences.
-- API row locks need narrow UPDATE grants even on immutable tables; existing
-- triggers still enforce their contracts. Mutable metadata lock columns are
-- actual write privileges, not a separate read-only lock capability.
-- This is a process privilege boundary, NOT tenant RLS or arbitrary-SQL safety.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"api_role";
GRANT SELECT, INSERT, UPDATE(version,deleted_at,updated_at)
  ON public.xiangwan_activity_types TO :"api_role";
GRANT SELECT, INSERT ON public.xiangwan_instance_leader_versions TO :"api_role";
GRANT SELECT ON
  public.tenants, public.principals, public.identity_links, public.principal_product_states,
  public.contents, public.blocks, public.content_governance, public.files,
  public.xiangwan_runtime_generations, public.xiangwan_admin_identity_links, public.xiangwan_admin_grants,
  public.xiangwan_activity_series, public.xiangwan_activity_instances, public.xiangwan_activity_sessions,
  public.xiangwan_brand_profiles, public.xiangwan_capacity_holds, public.xiangwan_checkin_credentials,
  public.xiangwan_checkins, public.xiangwan_consumer_profiles, public.xiangwan_host_applications,
  public.xiangwan_instance_cancellation_previews, public.xiangwan_instance_role_bindings,
  public.xiangwan_orders, public.xiangwan_payment_attempts, public.xiangwan_payment_query_leases,
  public.xiangwan_people_binding_invitations, public.xiangwan_people_bindings, public.xiangwan_people_profiles,
  public.xiangwan_questionnaire_templates, public.xiangwan_refund_cases, public.xiangwan_registration_contact_defaults,
  public.xiangwan_registrations, public.xiangwan_session_cancellation_previews, public.xiangwan_admin_sessions,
  public.xiangwan_activity_instance_copies, public.xiangwan_admin_audit_events, public.xiangwan_admin_operations,
  public.xiangwan_brand_profile_publications, public.xiangwan_checkin_events, public.xiangwan_checkin_verification_attempts,
  public.xiangwan_checkin_correction_outbox, public.xiangwan_consumer_profile_candidates,
  public.xiangwan_consumer_profile_moderation_decisions, public.xiangwan_consumer_profile_publications,
  public.xiangwan_coupon_correction_events, public.xiangwan_coupon_entries, public.xiangwan_coupon_grant_policy_versions,
  public.xiangwan_coupons, public.xiangwan_data_rights_cases, public.xiangwan_data_rights_case_events,
  public.xiangwan_host_application_consents, public.xiangwan_host_rule_versions, public.xiangwan_identity_login_events,
  public.xiangwan_instance_cancellation_receipts, public.xiangwan_instance_questionnaires,
  public.xiangwan_publication_events, public.xiangwan_questionnaire_fields, public.xiangwan_questionnaire_template_versions,
  public.xiangwan_questionnaire_versions, public.xiangwan_refund_events, public.xiangwan_registration_answers,
  public.xiangwan_registration_snapshots, public.xiangwan_resource_content_snapshots,
  public.xiangwan_resource_moderation_observations, public.xiangwan_resource_publications,
  public.xiangwan_resource_relations, public.xiangwan_review_photo_curations, public.xiangwan_review_resource_replacements,
  public.xiangwan_session_cancellation_receipts, public.xiangwan_payment_observations,
  public.xiangwan_payment_transaction_observations, public.xiangwan_series_favorites,
  public.xiangwan_admin_login_attempts, public.xiangwan_security_throttles,
  public.xiangwan_avatar_gc_markers, public.xiangwan_brand_hero_gc_markers, public.xiangwan_cover_gc_markers,
  public.xiangwan_contribution_entries, public.xiangwan_payment_merchant_config_generations,
  public.xiangwan_consumer_profile_moderation_jobs, public.xiangwan_scheduled_publications
TO :"api_role";

-- Auth owns these shared facts. Initial role/status/tenant values are required
-- by real login creation; subsequent authority changes are deliberately absent.
GRANT INSERT(id,nickname,avatar_url,primary_tenant_id,role,status,last_active_at,created_at,updated_at),
  UPDATE(nickname,avatar_url,avatar_file_id,last_active_at,updated_at) ON public.principals TO :"api_role";
GRANT INSERT(id,principal_id,provider,provider_id,app_id,union_id,metadata,created_at),
  UPDATE(union_id) ON public.identity_links TO :"api_role";
GRANT INSERT, UPDATE(phone_bound,profile_completed,last_login_at,last_login_app_id,updated_at)
  ON public.principal_product_states TO :"api_role";
-- Mounted review creation produces a new immutable revision and snapshot.
-- It does not need Content body updates, Block deletion or Storage file writes.
GRANT INSERT, UPDATE(updated_at) ON public.contents TO :"api_role";
GRANT INSERT ON public.blocks TO :"api_role";

GRANT INSERT ON
  public.xiangwan_activity_series, public.xiangwan_activity_instances, public.xiangwan_activity_sessions,
  public.xiangwan_brand_profiles, public.xiangwan_capacity_holds, public.xiangwan_checkin_credentials,
  public.xiangwan_checkins, public.xiangwan_consumer_profiles, public.xiangwan_host_applications,
  public.xiangwan_instance_cancellation_previews, public.xiangwan_instance_role_bindings,
  public.xiangwan_orders, public.xiangwan_payment_attempts, public.xiangwan_payment_query_leases,
  public.xiangwan_people_binding_invitations, public.xiangwan_people_bindings, public.xiangwan_people_profiles,
  public.xiangwan_questionnaire_templates, public.xiangwan_refund_cases, public.xiangwan_registration_contact_defaults,
  public.xiangwan_registrations, public.xiangwan_session_cancellation_previews, public.xiangwan_admin_sessions,
  public.xiangwan_activity_instance_copies, public.xiangwan_admin_audit_events, public.xiangwan_admin_operations,
  public.xiangwan_brand_profile_publications, public.xiangwan_checkin_events, public.xiangwan_checkin_verification_attempts,
  public.xiangwan_checkin_correction_outbox, public.xiangwan_consumer_profile_candidates,
  public.xiangwan_consumer_profile_moderation_decisions, public.xiangwan_consumer_profile_publications,
  public.xiangwan_coupon_correction_events, public.xiangwan_coupon_entries, public.xiangwan_coupon_grant_policy_versions,
  public.xiangwan_coupons, public.xiangwan_data_rights_cases, public.xiangwan_data_rights_case_events,
  public.xiangwan_host_application_consents, public.xiangwan_host_rule_versions, public.xiangwan_identity_login_events,
  public.xiangwan_instance_cancellation_receipts, public.xiangwan_instance_questionnaires,
  public.xiangwan_publication_events, public.xiangwan_questionnaire_fields, public.xiangwan_questionnaire_template_versions,
  public.xiangwan_questionnaire_versions, public.xiangwan_refund_events, public.xiangwan_registration_answers,
  public.xiangwan_registration_snapshots, public.xiangwan_resource_content_snapshots,
  public.xiangwan_resource_moderation_observations, public.xiangwan_resource_publications,
  public.xiangwan_resource_relations, public.xiangwan_review_photo_curations, public.xiangwan_review_resource_replacements,
  public.xiangwan_session_cancellation_receipts, public.xiangwan_payment_observations,
  public.xiangwan_payment_transaction_observations, public.xiangwan_series_favorites,
  public.xiangwan_admin_login_attempts, public.xiangwan_security_throttles,
  public.xiangwan_avatar_gc_markers, public.xiangwan_brand_hero_gc_markers, public.xiangwan_cover_gc_markers,
  public.xiangwan_consumer_profile_moderation_jobs, public.xiangwan_scheduled_publications
TO :"api_role";

GRANT UPDATE(title,activity_type,home_visible,favorite_count,status,successful_published_instance_count,is_recurring,
  current_public_instance_id,historical_registration_count,version,updated_at) ON public.xiangwan_activity_series TO :"api_role";
-- Draft reassignment updates only Series membership and the allocated issue.
-- The authorized command rejects published/copy/registration history and fences
-- source/target Series and Instance versions in the same audited transaction.
GRANT UPDATE(title,status,series_id,issue_no,activity_type,quick_tag_codes,publication_version,published_at,completed_at,scheduled_at,
  presentation_revision,cover_image_url,group_join_image_url,detail_blocks,registration_settings,deleted_at,deleted_by,deletion_reason,version,updated_at) ON public.xiangwan_activity_instances TO :"api_role";
GRANT UPDATE(title,registration_start_at,registration_end_at,session_start_at,session_end_at,capacity,group_minimum,
  low_stock_threshold,price_cents,delivery_mode,area_code,venue_name,address,longitude,latitude,
  online_participation_mode,online_participation_compliant,sort_order,status,published_at,
  confirmed_registration_count,active_hold_count,checked_in_registration_count,version,updated_at)
  ON public.xiangwan_activity_sessions TO :"api_role";
GRANT UPDATE(current_publication_version,version,updated_at) ON public.xiangwan_brand_profiles TO :"api_role";
GRANT UPDATE(hold_status,converted_at,released_at,release_reason,version,updated_at) ON public.xiangwan_capacity_holds TO :"api_role";
GRANT UPDATE(credential_status,revoked_at,revocation_reason,version,updated_at) ON public.xiangwan_checkin_credentials TO :"api_role";
GRANT UPDATE(checkin_status,revoked_by,revoked_at,revocation_reason,version,updated_at) ON public.xiangwan_checkins TO :"api_role";
GRANT UPDATE(occupation,introduction,tags,occupation_public,introduction_public,tags_public,
  privacy_policy_version,published_candidate_id,version,updated_at) ON public.xiangwan_consumer_profiles TO :"api_role";
GRANT UPDATE(application_status,reviewed_by,reviewed_at,review_comment,withdrawn_by,withdrawn_at,version,updated_at)
  ON public.xiangwan_host_applications TO :"api_role";
GRANT UPDATE(consumed_at) ON public.xiangwan_instance_cancellation_previews TO :"api_role";
GRANT UPDATE(role_status,revoked_by,revoked_at,revocation_reason,version,updated_at) ON public.xiangwan_instance_role_bindings TO :"api_role";
GRANT UPDATE(payment_status,actual_paid_cents,wechat_transaction_id,paid_at,closed_at,version,updated_at) ON public.xiangwan_orders TO :"api_role";
-- These are API-owned prepay/query leases, not the asynchronous worker queues.
GRANT UPDATE(generation_id,attempt_status,owner_token,lease_expires_at,prepay_id,client_timestamp,client_nonce,
  client_package,client_sign_type,client_pay_sign,provider_request_id,last_error_class,completed_at,version,updated_at)
  ON public.xiangwan_payment_attempts TO :"api_role";
GRANT SELECT, INSERT ON public.xiangwan_payment_cashier_retries TO :"api_role";
GRANT UPDATE(generation_id,query_status,owner_token,lease_expires_at,next_query_at,last_trade_state,last_error_class,
  last_provider_request_id,completed_at,version,updated_at) ON public.xiangwan_payment_query_leases TO :"api_role";
GRANT UPDATE(invitation_status,revoked_by,revocation_reason,revoked_at,accepted_by,binding_id,claim_operation_id,
  consent_policy_version,accepted_at,version,updated_at) ON public.xiangwan_people_binding_invitations TO :"api_role";
GRANT UPDATE(binding_status,revoked_by,revoked_at,revocation_reason,version,updated_at) ON public.xiangwan_people_bindings TO :"api_role";
GRANT UPDATE(display_name,headline,introduction,profile_status,moderation_status,moderated_by,moderated_at,
  updated_by,version,updated_at) ON public.xiangwan_people_profiles TO :"api_role";
GRANT UPDATE(name,description,current_version,status,updated_by,updated_at) ON public.xiangwan_questionnaire_templates TO :"api_role";
GRANT UPDATE(refund_status,successful_refund_cents,processing_started_at,resolved_at,handled_by,external_refund_id,
  evidence_reference,operator_note,failure_reason,version,updated_at) ON public.xiangwan_refund_cases TO :"api_role";
GRANT UPDATE(phone_e164,privacy_policy_version,contact_policy_version,version,updated_at) ON public.xiangwan_registration_contact_defaults TO :"api_role";
GRANT UPDATE(participation_status,confirmed_at,cancelled_at,cancellation_reason,version,updated_at) ON public.xiangwan_registrations TO :"api_role";
GRANT UPDATE(consumed_at) ON public.xiangwan_session_cancellation_previews TO :"api_role";
GRANT UPDATE(last_seen_at,idle_expires_at,revoked_at,revocation_reason,version) ON public.xiangwan_admin_sessions TO :"api_role";

GRANT DELETE ON public.xiangwan_series_favorites, public.xiangwan_admin_login_attempts,
  public.xiangwan_security_throttles, public.xiangwan_avatar_gc_markers,
  public.xiangwan_brand_hero_gc_markers, public.xiangwan_cover_gc_markers TO :"api_role";
GRANT UPDATE ON public.xiangwan_admin_login_attempts, public.xiangwan_security_throttles TO :"api_role";
GRANT UPDATE(deleted_at) ON public.xiangwan_avatar_gc_markers,
  public.xiangwan_brand_hero_gc_markers, public.xiangwan_cover_gc_markers TO :"api_role";

-- Existing immutable triggers preserve authority/facts; these columns permit
-- the actual SELECT FOR SHARE/UPDATE paths without granting authority writes.
GRANT UPDATE(singleton_id) ON public.xiangwan_runtime_generations TO :"api_role";
GRANT UPDATE(tenant_id) ON public.xiangwan_admin_identity_links, public.xiangwan_admin_grants TO :"api_role";
GRANT UPDATE(operation_id) ON public.xiangwan_admin_operations TO :"api_role";
GRANT UPDATE(id) ON public.xiangwan_consumer_profile_candidates, public.xiangwan_resource_relations,
  public.xiangwan_resource_publications, public.xiangwan_coupons, public.xiangwan_coupon_entries,
  public.xiangwan_data_rights_cases, public.xiangwan_payment_merchant_config_generations,
  public.xiangwan_resource_moderation_observations TO :"api_role";
GRANT UPDATE(relation_id) ON public.xiangwan_resource_content_snapshots TO :"api_role";
GRANT UPDATE(policy_version) ON public.xiangwan_coupon_grant_policy_versions TO :"api_role";

-- API creates/supersedes/cancels tasks. Missing attempt_count prevents the full
-- worker claim flow; shared cancellation/completion columns remain writable.
GRANT UPDATE(job_status,lease_token,lease_expires_at,last_result,updated_at)
  ON public.xiangwan_consumer_profile_moderation_jobs TO :"api_role";
GRANT UPDATE(status,next_attempt_at,last_error,lease_token,lease_expires_at,updated_at,version)
  ON public.xiangwan_scheduled_publications TO :"api_role";
-- Order-close trigger 791 inserts this task; the API gets no worker UPDATE.
-- Its ON CONFLICT target requires SELECT on the two conflict-key columns.
GRANT SELECT(tenant_id,order_id) ON public.xiangwan_payment_close_jobs TO :"api_role";
GRANT INSERT(id,tenant_id,order_id,principal_id,payment_app_id,payment_merchant_id,
  merchant_config_generation_id,out_trade_no,amount_cents,job_status,next_attempt_at,attempt_count,version,created_at,updated_at)
  ON public.xiangwan_payment_close_jobs TO :"api_role";
GRANT SELECT, INSERT ON public.xiangwan_review_state_versions, public.xiangwan_instance_review_selections TO :"api_role";
GRANT SELECT, INSERT ON public.xiangwan_series_questionnaire_defaults, public.xiangwan_questionnaire_responses TO :"api_role";
GRANT UPDATE (status,published_by,published_at,updated_at) ON public.xiangwan_questionnaire_versions TO :"api_role";
-- Refund case guards read approved executions even in the manual path.
-- Approval snapshots/observations are immutable; only delivery metadata moves.
GRANT SELECT, INSERT ON public.xiangwan_refund_executions,
  public.xiangwan_refund_provider_observations TO :"api_role";
GRANT UPDATE(execution_status,attempt_count,owner_token,lease_expires_at,next_attempt_at,
  last_error,provider_refund_id,success_at,updated_at)
  ON public.xiangwan_refund_executions TO :"api_role";

-- Independent notice history and consent are append-only, never UPDATE/DELETE.
GRANT SELECT,INSERT ON public.xiangwan_presentation_roles TO :"api_role";
GRANT SELECT,INSERT ON public.xiangwan_policy_heads,public.xiangwan_policy_publications,public.xiangwan_policy_revisions TO :"api_role";
GRANT SELECT ON public.xiangwan_policy_epochs TO :"api_role";
GRANT UPDATE(version) ON public.xiangwan_policy_epochs TO :"api_role";
GRANT SELECT,INSERT ON public.xiangwan_media_safety_reviews TO :"api_role";
GRANT SELECT,INSERT ON public.xiangwan_works,public.xiangwan_work_versions TO :"api_role";
GRANT SELECT,INSERT ON public.xiangwan_review_media_uploads TO :"api_role";
GRANT UPDATE(confirmed_at) ON public.xiangwan_review_media_uploads TO :"api_role";
-- The private upload/confirmation/binding transaction composes Storage's
-- existing owner-scoped seam. No cleanup claim/delete columns are writable.
GRANT INSERT(id,principal_id,filename,mime,size,file_key,cdn_url,status,created_at,metadata,delete_after)
  ON public.files TO :"api_role";
GRANT UPDATE(status,delete_after,metadata) ON public.files TO :"api_role";
GRANT SELECT,INSERT ON public.xiangwan_refund_funding_proofs TO :"api_role";
GRANT UPDATE(version) ON public.xiangwan_works TO :"api_role";
GRANT UPDATE(version,draft_content,published_version,published_content,updated_by,updated_at) ON public.xiangwan_policy_heads TO :"api_role";
GRANT UPDATE(name,active,version,deleted_at,updated_at) ON public.xiangwan_presentation_roles TO :"api_role";
GRANT SELECT, INSERT ON public.xiangwan_registration_notice_versions, public.xiangwan_registration_notice_consents, public.xiangwan_session_corrections TO :"api_role";

GRANT SELECT, INSERT ON public.xiangwan_refund_coupon_jobs TO :"api_role";
GRANT UPDATE(next_attempt_at, attempt_count, completed_at, updated_at)
    ON public.xiangwan_refund_coupon_jobs TO :"api_role";

COMMIT;
