package postgres

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"github.com/google/uuid"
	"strings"
	"unicode"
	"unicode/utf8"
)

func (service *ReviewMediaUploads) GetReviewMediaUpload(ctx context.Context, actor admin.Principal, file uuid.UUID) (admin.ReviewMediaUpload, error) {
	if !service.valid(ctx, actor) {
		return admin.ReviewMediaUpload{}, admin.ErrInvalidMediaUpload
	}
	intent, err := service.readAuthorizedIntent(ctx, actor, file)
	return intent.ReviewMediaUpload, err
}

func (service *ReviewMediaUploads) ReviewMediaSafety(ctx context.Context, actor admin.Principal, command admin.ReviewMediaSafetyCommand) (result admin.ReviewMediaSafetyReceipt, resultErr error) {
	const kind = "media.safety_review"
	const policy = "xiangwan-media-human-review-v1"
	if !service.valid(ctx, actor) || !validWriteIdentity(actor.PrincipalID, actor.IdentityLinkID, command.OperationID, command.RequestID) || command.FileID == uuid.Nil || !validReviewMediaChecksum(command.SHA256) || (command.Decision != "approved" && command.Decision != "rejected") || command.Reason != strings.TrimSpace(command.Reason) || utf8.RuneCountInString(command.Reason) < 1 || utf8.RuneCountInString(command.Reason) > 500 || strings.IndexFunc(command.Reason, unicode.IsControl) >= 0 {
		return result, admin.ErrInvalidMediaUpload
	}
	defer func() {
		resultErr = service.catalog.auditRejectedCommand(ctx, actor.PrincipalID, actor.IdentityLinkID, command.OperationID, kind, "file", command.FileID, command.RequestID, resultErr)
	}()
	digest, err := commandDigest(struct {
		File                   uuid.UUID
		Hash, Decision, Reason string
	}{command.FileID, command.SHA256, command.Decision, command.Reason})
	if err != nil {
		return result, err
	}
	tx, err := service.catalog.beginActivityWrite(ctx, actor.PrincipalID, actor.IdentityLinkID, command.OperationID)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if receipt, replay, err := readOperation[operationResult[admin.ReviewMediaSafetyReceipt]](ctx, tx, service.catalog.tenantID, actor.PrincipalID, command.OperationID, kind, digest); err != nil {
		return result, err
	} else if replay {
		if err = tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	intent, err := readReviewMediaIntent(ctx, tx.Tx, service.catalog.tenantID, command.FileID)
	if err != nil {
		return result, err
	}
	if intent.ActorID != actor.PrincipalID || intent.IdentityLinkID != actor.IdentityLinkID {
		return result, admin.ErrScopeForbidden
	}
	if intent.ConfirmedAt == nil || intent.SHA256 != command.SHA256 {
		return result, admin.ErrMediaUploadConflict
	}
	if err = lockReviewMediaTarget(ctx, tx.Tx, service.catalog.tenantID, intent.InstanceID, intent.SessionID); err != nil {
		return result, err
	}
	var opened bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_admin_audit_events WHERE tenant_id=$1 AND actor_id=$2 AND target_type='file' AND target_id=$3 AND action_code='media.private_preview_opened' AND details->>'identity_link_id'=$4 AND occurred_at>=$5)`, service.catalog.tenantID, actor.PrincipalID, command.FileID, actor.IdentityLinkID.String(), *intent.ConfirmedAt).Scan(&opened); err != nil {
		return result, err
	}
	if !opened {
		return result, admin.ErrMediaUploadConflict
	}
	var existing bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_media_safety_reviews WHERE tenant_id=$1 AND file_id=$2)`, service.catalog.tenantID, command.FileID).Scan(&existing); err != nil {
		return result, err
	}
	if existing {
		return result, admin.ErrMediaUploadConflict
	}
	now := service.catalog.now().UTC()
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_media_safety_reviews(tenant_id,file_id,operation_id,sha256,decision,policy_version,reason,actor_id,identity_link_id,reviewed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, service.catalog.tenantID, command.FileID, command.OperationID, command.SHA256, command.Decision, policy, command.Reason, actor.PrincipalID, actor.IdentityLinkID, now)
	if err != nil {
		return result, err
	}
	result = admin.ReviewMediaSafetyReceipt{FileID: command.FileID, SHA256: command.SHA256, Decision: command.Decision, PolicyVersion: policy}
	if err = writeOperationAndAudit(ctx, tx, service.catalog.tenantID, actor.PrincipalID, actor.IdentityLinkID, command.OperationID, kind, digest, operationResult[admin.ReviewMediaSafetyReceipt]{Value: result}, command.FileID, 1, command.RequestID, now); err != nil {
		return result, err
	}
	if err = tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
