package postgres

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
)

func (s *ReviewMediaUploads) requireBoundMedia(ctx context.Context, tx *sql.Tx, actor admin.Principal, instance, file uuid.UUID) (storedReviewMediaIntent, error) {
	intent, err := readReviewMediaIntent(ctx, tx, s.catalog.tenantID, file)
	if err != nil {
		return intent, err
	}
	if intent.InstanceID != instance || intent.SessionID != nil || intent.ConfirmedAt == nil {
		return intent, admin.ErrMediaUploadConflict
	}
	owned := intent.ActorID == actor.PrincipalID && intent.IdentityLinkID == actor.IdentityLinkID
	if !owned {
		var bound bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_resource_relations r
   JOIN contents c ON c.id=r.content_id AND c.tenant_id=r.tenant_id AND c.principal_id=r.created_by
    AND c.type='review' AND c.metadata->>'product_code'='wq-xiangwan' AND c.visibility='private'
    AND c.status IN ('active','reviewing') AND c.deleted_at IS NULL AND c.updated_at=r.content_revision_at
   JOIN blocks b ON b.content_id=c.id
   WHERE r.tenant_id=$1 AND r.instance_id=$2 AND r.session_id IS NULL AND r.relation_kind IN ('instance_review','excellent_work') AND b.data->>'file_id'=$3
   AND NOT EXISTS(SELECT 1 FROM content_governance g WHERE g.content_id=c.id)
   AND (r.id IN (SELECT draft_relation_id FROM xiangwan_review_state_versions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1)
    OR r.id IN (SELECT published_relation_id FROM xiangwan_review_state_versions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1)
    OR EXISTS(SELECT 1 FROM xiangwan_works h JOIN xiangwan_work_versions v ON v.tenant_id=h.tenant_id AND v.work_id=h.work_id AND v.version=h.version WHERE h.tenant_id=$1 AND v.deleted_at IS NULL AND r.id IN (v.draft_relation_id,v.published_relation_id))))`, s.catalog.tenantID, instance, file.String()).Scan(&bound)
		if err != nil {
			return intent, err
		}
		if !bound {
			return intent, admin.ErrScopeForbidden
		}
	}
	var live bool
	err = tx.QueryRowContext(ctx, `SELECT true FROM files WHERE id=$1 AND principal_id=$2 AND file_key='xiangwan-review/'||id::text AND mime=$3 AND size=$4 AND status='confirmed' AND deleting_at IS NULL AND expired_at IS NULL AND (delete_after IS NULL OR ($5 AND delete_after>clock_timestamp())) FOR SHARE`, file, intent.ActorID, intent.MIME, intent.Size, owned).Scan(&live)
	if errors.Is(err, sql.ErrNoRows) {
		return intent, admin.ErrMediaUploadExpired
	}
	if err != nil {
		return intent, err
	}
	return intent, nil
}
func (s *ReviewMediaUploads) OpenBoundReviewMediaPreview(ctx context.Context, actor admin.Principal, instance, file uuid.UUID) (admin.ReviewMediaPreview, error) {
	if !s.valid(ctx, actor) || instance == uuid.Nil || file == uuid.Nil {
		return admin.ReviewMediaPreview{}, admin.ErrInvalidMediaUpload
	}
	tx, err := s.catalog.beginActivityWrite(ctx, actor.PrincipalID, actor.IdentityLinkID, file)
	if err != nil {
		return admin.ReviewMediaPreview{}, err
	}
	defer func() { _ = tx.Rollback() }()
	intent, err := s.requireBoundMedia(ctx, tx.Tx, actor, instance, file)
	if err != nil {
		return admin.ReviewMediaPreview{}, err
	}
	if err = auditReviewMediaWrite(ctx, tx.Tx, s.catalog.tenantID, actor.PrincipalID, actor.IdentityLinkID, "media.bound_preview_attempt", file, s.catalog.now().UTC()); err != nil {
		return admin.ReviewMediaPreview{}, err
	}
	if err = tx.Commit(); err != nil {
		return admin.ReviewMediaPreview{}, err
	}
	reader, err := s.stager.OpenSelected(ctx, file, intent.MIME, intent.Size, intent.SHA256)
	if err != nil {
		return admin.ReviewMediaPreview{}, mapReviewMediaStorageError(err)
	}
	confirmed, err := s.catalog.beginActivityWrite(ctx, actor.PrincipalID, actor.IdentityLinkID, file)
	if err != nil {
		_ = reader.Close()
		return admin.ReviewMediaPreview{}, err
	}
	defer func() { _ = confirmed.Rollback() }()
	if _, err = s.requireBoundMedia(ctx, confirmed.Tx, actor, instance, file); err != nil {
		_ = reader.Close()
		return admin.ReviewMediaPreview{}, err
	}
	if err = auditReviewMediaWrite(ctx, confirmed.Tx, s.catalog.tenantID, actor.PrincipalID, actor.IdentityLinkID, "media.bound_preview_opened", file, s.catalog.now().UTC()); err != nil {
		_ = reader.Close()
		return admin.ReviewMediaPreview{}, err
	}
	if err = confirmed.Commit(); err != nil {
		_ = reader.Close()
		return admin.ReviewMediaPreview{}, err
	}
	return admin.ReviewMediaPreview{Reader: reader, MIME: intent.MIME, Size: intent.Size}, nil
}
