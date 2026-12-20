package activitypostgres

import "fmt"

// Archiving is a status-only transition that preserves the published resource
// history. Accept its single version increment only when the immutable admin
// receipt proves the exact current row was archived. Any later edit or other
// version drift still invalidates the pinned publication.
// All arguments are fixed SQL identifiers supplied by the reader, never input.
func PublicResourceTargetVersionSQL(targetAlias, targetType, relationAlias string) string {
	return fmt.Sprintf(`(
    %[1]s.version = %[3]s.expected_target_version
    OR (
        %[1]s.status = 'archived'
        AND %[1]s.version - 1 = %[3]s.expected_target_version
        AND EXISTS (
            SELECT 1
            FROM xiangwan_admin_audit_events AS archive_receipt
            WHERE archive_receipt.tenant_id = %[3]s.tenant_id
              AND archive_receipt.action_code = '%[2]s.archive'
              AND archive_receipt.target_type = '%[2]s'
              AND archive_receipt.target_id = %[1]s.id
              AND archive_receipt.details->>'result_id' = %[1]s.id::TEXT
              AND archive_receipt.details->'result_version' = to_jsonb(%[1]s.version)
              AND archive_receipt.occurred_at = %[1]s.updated_at
        )
    )
)`, targetAlias, targetType, relationAlias)
}

// PublicReviewExistsSQL is the complete managed public-review chain shared by
// catalogue and resource readers. Expressions are fixed SQL identifiers (or
// bound parameters) supplied by adapters, never request input. Keeping this
// alongside the archive predicate avoids requiring a schema-function upgrade
// for a read projection and preserves every immutable publication gate.
func PublicReviewExistsSQL(tenantExpression, instanceExpression string) string {
	return fmt.Sprintf(`EXISTS (
    SELECT 1 FROM xiangwan_activity_instances a
    JOIN xiangwan_resource_relations r ON r.tenant_id=a.tenant_id AND r.instance_id=a.id
        AND r.series_id=a.series_id AND r.relation_kind='instance_review' AND r.session_id IS NULL
        AND r.access_policy='public'
        AND %[3]s
    JOIN xiangwan_resource_publications p ON p.tenant_id=r.tenant_id AND p.relation_id=r.id
        AND p.content_id=r.content_id AND p.content_revision_at=r.content_revision_at
        AND p.expected_target_version=r.expected_target_version AND p.access_policy=r.access_policy
    JOIN xiangwan_resource_content_snapshots s ON s.tenant_id=r.tenant_id AND s.relation_id=r.id
        AND s.content_id=r.content_id AND s.content_revision_at=r.content_revision_at
    JOIN xiangwan_resource_moderation_observations m ON m.tenant_id=r.tenant_id AND m.id=p.approval_observation_id
        AND m.relation_id=r.id AND m.content_id=r.content_id AND m.content_revision_at=r.content_revision_at
        AND m.subject_digest=s.subject_digest AND m.decision='approved'
    JOIN contents c ON c.id=r.content_id AND c.tenant_id=r.tenant_id AND c.principal_id=r.created_by
        AND c.type='review' AND c.visibility='private' AND c.status IN ('active','reviewing')
        AND c.deleted_at IS NULL AND c.updated_at=r.content_revision_at
    WHERE a.tenant_id=%[1]s AND a.id=%[2]s AND a.status IN ('completed','archived')
        AND a.completed_at IS NOT NULL AND a.completed_at<=now()
        AND xiangwan_review_relation_visible(a.tenant_id,a.id,r.id)
        AND NOT EXISTS(SELECT 1 FROM xiangwan_review_resource_replacements x WHERE x.tenant_id=a.tenant_id AND x.previous_relation_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=c.id)
)`, tenantExpression, instanceExpression, PublicResourceTargetVersionSQL("a", "instance", "r"))
}
