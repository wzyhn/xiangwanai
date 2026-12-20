package resourcepostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
)

// The source is loaded from the workflow's immutable expected version, never
// from a client-supplied File/source tuple. The final transaction still checks
// that this is the current workflow version before saving anything.
func (w *ReviewResourceWriter) resolveRetainedMedia(ctx context.Context, source *uuid.UUID, command resource.CreateReviewResourceCommand) (resource.CreateReviewResourceCommand, error) {
	if source == nil || len(command.Files) == 0 {
		return command, nil
	}
	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return command, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = w.authorize(ctx, tx, command.ActorID, command.IdentityLinkID); err != nil {
		return command, err
	}
	for index, file := range command.Files {
		var matches bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_resource_relations r
 JOIN contents c ON c.id=r.content_id AND c.tenant_id=r.tenant_id AND c.principal_id=r.created_by
  AND c.type='review' AND c.metadata->>'product_code'='wq-xiangwan' AND c.visibility='private'
  AND c.status IN ('active','reviewing') AND c.deleted_at IS NULL AND c.updated_at=r.content_revision_at
 JOIN blocks b ON b.content_id=c.id
 WHERE r.tenant_id=$1 AND r.id=$2 AND r.instance_id=$3 AND r.session_id IS NOT DISTINCT FROM $4::uuid AND r.relation_kind IN ('instance_review','excellent_work')
 AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=c.id)
 AND b.data->>'managed_kind'='file' AND b.data->>'file_id'=$5 AND b.data->>'sha256'=$6 AND b.data->>'media_kind'=$7)`, w.tenantID, *source, command.InstanceID, command.SessionID, file.FileID.String(), file.SHA256, file.Kind).Scan(&matches); err != nil {
			return command, err
		}
		if matches {
			id := *source
			command.Files[index].RetainedFromRelationID = &id
		}
	}
	return command, tx.Commit()
}
func readRetainedMediaFileFacts(ctx context.Context, q reviewMediaFactsQuery, tenant uuid.UUID, command resource.CreateReviewResourceCommand, selected resource.ReviewResourceFile) (reviewMediaFileFacts, error) {
	var facts reviewMediaFileFacts
	if selected.RetainedFromRelationID == nil {
		return facts, resource.ErrReviewResourceConflict
	}
	err := q.QueryRowContext(ctx, `SELECT u.actor_id,u.mime,u.expected_size,u.expected_sha256
 FROM xiangwan_review_media_uploads u
 JOIN files f ON f.id=u.file_id AND f.principal_id=u.actor_id AND f.status='confirmed' AND f.deleting_at IS NULL AND f.expired_at IS NULL AND f.delete_after IS NULL AND f.mime=u.mime AND f.size=u.expected_size AND f.file_key='xiangwan-review/'||f.id::text
 JOIN xiangwan_media_safety_reviews safety ON safety.tenant_id=u.tenant_id AND safety.file_id=u.file_id AND safety.sha256=u.expected_sha256 AND safety.actor_id=u.actor_id AND safety.identity_link_id=u.identity_link_id AND safety.decision='approved' AND safety.policy_version='xiangwan-media-human-review-v1' AND safety.reviewed_at>=u.confirmed_at
 WHERE u.tenant_id=$1 AND u.file_id=$2 AND u.instance_id=$3 AND u.session_id IS NOT DISTINCT FROM $4::uuid AND u.media_kind=$5 AND u.expected_sha256=$6 AND u.confirmed_at IS NOT NULL
 AND EXISTS(SELECT 1 FROM xiangwan_resource_relations r JOIN xiangwan_resource_content_snapshots snapshot ON snapshot.tenant_id=r.tenant_id AND snapshot.relation_id=r.id AND snapshot.content_id=r.content_id AND snapshot.content_revision_at=r.content_revision_at
 JOIN contents c ON c.id=r.content_id AND c.tenant_id=r.tenant_id AND c.principal_id=r.created_by
  AND c.type='review' AND c.metadata->>'product_code'='wq-xiangwan' AND c.visibility='private'
  AND c.status IN ('active','reviewing') AND c.deleted_at IS NULL AND c.updated_at=r.content_revision_at
 JOIN blocks b ON b.content_id=c.id WHERE r.tenant_id=u.tenant_id AND r.id=$7 AND r.instance_id=u.instance_id AND r.session_id IS NOT DISTINCT FROM u.session_id AND r.relation_kind IN ('instance_review','excellent_work')
 AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=c.id)
 AND b.data->>'managed_kind'='file' AND b.data->>'file_id'=u.file_id::text AND b.data->>'sha256'=u.expected_sha256 AND b.data->>'media_kind'=u.media_kind)
 FOR SHARE OF u,f`, tenant, selected.FileID, command.InstanceID, command.SessionID, selected.Kind, selected.SHA256, *selected.RetainedFromRelationID).Scan(&facts.OwnerID, &facts.MIME, &facts.Size, &facts.SHA256)
	if errors.Is(err, sql.ErrNoRows) {
		return facts, resource.ErrReviewResourceConflict
	}
	if err != nil {
		return facts, err
	}
	if !validReviewFileMIME(selected.Kind, facts.MIME, facts.Size) {
		return facts, resource.ErrReviewResourceConflict
	}
	return facts, nil
}
