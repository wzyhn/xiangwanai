package postgres

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"strings"
	"unicode"
	"unicode/utf8"
)

func (catalog *Catalog) DeleteDraft(ctx context.Context, command admin.DeleteDraftCommand) (result admin.DraftDeletion, resultErr error) {
	const kind = "instance.draft_delete"
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, kind, "instance", command.InstanceID, command.RequestID, resultErr)
	}()
	command.Reason = strings.TrimSpace(command.Reason)
	if !catalog.valid(ctx) || !validWriteIdentity(command.ActorID, command.IdentityLinkID, command.OperationID, command.RequestID) || command.InstanceID == uuid.Nil || command.ExpectedVersion < 1 || utf8.RuneCountInString(command.Reason) < 1 || utf8.RuneCountInString(command.Reason) > 500 || strings.IndexFunc(command.Reason, unicode.IsControl) >= 0 {
		return result, admin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		InstanceID uuid.UUID
		Version    int64
		Reason     string
	}{command.InstanceID, command.ExpectedVersion, command.Reason})
	if err != nil {
		return result, err
	}
	tx, err := catalog.beginActivityWriteWithIsolation(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, sql.LevelReadCommitted)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if receipt, replay, err := readOperation[operationResult[admin.DraftDeletion]](ctx, tx, catalog.tenantID, command.ActorID, command.OperationID, kind, digest); err != nil {
		return result, err
	} else if replay {
		if err = tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	var status string
	var version, publications int64
	var published, deleted sql.NullTime
	err = tx.QueryRowContext(ctx, `SELECT status,version,publication_version,published_at,deleted_at FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, catalog.tenantID, command.InstanceID).Scan(&status, &version, &publications, &published, &deleted)
	if errors.Is(err, sql.ErrNoRows) || deleted.Valid {
		return result, admin.ErrTargetNotFound
	}
	if err != nil {
		return result, err
	}
	if version != command.ExpectedVersion {
		return result, admin.ErrVersionConflict
	}
	if status != "draft" || publications != 0 || published.Valid {
		return result, admin.ErrDraftHasReferences
	}
	rows, err := tx.QueryContext(ctx, `SELECT status,published_at,confirmed_registration_count,active_hold_count,checked_in_registration_count FROM xiangwan_activity_sessions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY id FOR UPDATE`, catalog.tenantID, command.InstanceID)
	if err != nil {
		return result, err
	}
	for rows.Next() {
		var state string
		var at sql.NullTime
		var confirmed, holds, checked int64
		if err = rows.Scan(&state, &at, &confirmed, &holds, &checked); err != nil {
			_ = rows.Close()
			return result, err
		}
		if state != "draft" || at.Valid || confirmed != 0 || holds != 0 || checked != 0 {
			_ = rows.Close()
			return result, admin.ErrDraftHasReferences
		}
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err = rows.Close(); err != nil {
		return result, err
	}
	// Draft metadata and the draft's own copy lineage survive a soft delete.
	// Keep the separate source FK in the scan so a source with copies is protected.
	// Unknown future business relations are blocked by default.
	refs, err := tx.QueryContext(ctx, `SELECT format('SELECT EXISTS(SELECT 1 FROM %s WHERE %I=$1 AND %I=$2)',c.conrelid::regclass,ta.attname,ia.attname)
 FROM pg_constraint c
 JOIN LATERAL generate_subscripts(c.confkey,1) ti ON true
 JOIN pg_attribute t ON t.attrelid=c.confrelid AND t.attnum=c.confkey[ti] AND t.attname='tenant_id'
 JOIN pg_attribute ta ON ta.attrelid=c.conrelid AND ta.attnum=c.conkey[ti]
 JOIN LATERAL generate_subscripts(c.confkey,1) ii ON true
 JOIN pg_attribute i ON i.attrelid=c.confrelid AND i.attnum=c.confkey[ii] AND i.attname='id'
 JOIN pg_attribute ia ON ia.attrelid=c.conrelid AND ia.attnum=c.conkey[ii]
 WHERE c.contype='f' AND c.confrelid='xiangwan_activity_instances'::regclass
 AND c.conrelid NOT IN ('xiangwan_activity_sessions'::regclass,'xiangwan_instance_leader_versions'::regclass,'xiangwan_registration_notice_versions'::regclass,'xiangwan_questionnaire_versions'::regclass)
 AND NOT (c.conrelid='xiangwan_activity_instance_copies'::regclass AND c.conname='xw_activity_instance_copies_target_fkey')
 ORDER BY c.conrelid,c.conname`)
	if err != nil {
		return result, err
	}
	queries := []string{}
	for refs.Next() {
		var query string
		if err = refs.Scan(&query); err != nil {
			_ = refs.Close()
			return result, err
		}
		queries = append(queries, query)
	}
	if err = refs.Err(); err != nil {
		_ = refs.Close()
		return result, err
	}
	if err = refs.Close(); err != nil {
		return result, err
	}
	for _, query := range queries {
		var exists bool
		if err = tx.QueryRowContext(ctx, query, catalog.tenantID, command.InstanceID).Scan(&exists); err != nil {
			return result, err
		}
		if exists {
			return result, admin.ErrDraftHasReferences
		}
	}
	result = admin.DraftDeletion{InstanceID: command.InstanceID, Version: version + 1, DeletedAt: catalog.now().UTC()}
	_, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_instances SET deleted_at=$3,deleted_by=$4,deletion_reason=$5,version=version+1,updated_at=$3 WHERE tenant_id=$1 AND id=$2`, catalog.tenantID, command.InstanceID, result.DeletedAt, command.ActorID, command.Reason)
	if err != nil {
		return result, fmt.Errorf("delete draft: %w", err)
	}
	if err = writeOperationAndAudit(ctx, tx, catalog.tenantID, command.ActorID, command.IdentityLinkID, command.OperationID, kind, digest, operationResult[admin.DraftDeletion]{Value: result}, command.InstanceID, result.Version, command.RequestID, result.DeletedAt); err != nil {
		return result, err
	}
	if err = tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
