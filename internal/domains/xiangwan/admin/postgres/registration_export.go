package postgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/requestctx"
	"context"
	"database/sql"
	"fmt"
	"github.com/google/uuid"
)

// ExportRegistrations reads the complete selected masked roster in one snapshot.
// It refuses oversized selections rather than silently truncating a CSV.
func (catalog *Catalog) ExportRegistrations(ctx context.Context, principal xiangwanadmin.Principal, filter xiangwanadmin.RegistrationFilter) (xiangwanadmin.RegistrationExport, error) {
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil || !validOptionalID(filter.SeriesID) || !validOptionalID(filter.InstanceID) || !validOptionalID(filter.SessionID) || !validParticipationState(filter.ParticipationState) {
		return xiangwanadmin.RegistrationExport{}, xiangwanadmin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return xiangwanadmin.RegistrationExport{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = catalog.authorizer.RequireActivityOperatorIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID); err != nil {
		return xiangwanadmin.RegistrationExport{}, err
	}
	if err = catalog.authorizer.lockRegistrationReadIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID, filter.SessionID); err != nil {
		return xiangwanadmin.RegistrationExport{}, err
	}
	args := []any{catalog.tenantID, nullableUUID(filter.SeriesID), nullableUUID(filter.InstanceID), nullableUUID(filter.SessionID), filter.ParticipationState, principal.PrincipalID, principal.IdentityLinkID}
	result := xiangwanadmin.RegistrationExport{Items: make([]xiangwanadmin.RegistrationItem, 0), AsOf: catalog.now().UTC()}
	if err = tx.QueryRowContext(ctx, registrationCountSQL, args...).Scan(&result.Total); err != nil {
		return result, fmt.Errorf("count masked registration export: %w", err)
	}
	if result.Total > xiangwanadmin.MaxRegistrationExportRows {
		return xiangwanadmin.RegistrationExport{}, xiangwanadmin.ErrRegistrationExportTooLarge
	}
	rows, err := tx.QueryContext(ctx, registrationListSQL, append(args, 0, xiangwanadmin.MaxRegistrationExportRows)...)
	if err != nil {
		return result, fmt.Errorf("read masked registration export: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		item, scanErr := scanRegistrationItem(rows)
		if scanErr != nil {
			return result, scanErr
		}
		result.Items = append(result.Items, item)
	}
	if err = rows.Err(); err != nil {
		return result, err
	}
	if err = rows.Close(); err != nil {
		return result, err
	}
	if int64(len(result.Items)) != result.Total {
		return xiangwanadmin.RegistrationExport{}, fmt.Errorf("registration export snapshot count mismatch")
	}
	requestID := requestctx.RequestID(ctx)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at)
 VALUES($1,$2,$3,'registration.masked_export','tenant',$2,$4,jsonb_build_object('identity_link_id',$5::TEXT,'series_id',$6::TEXT,'instance_id',$7::TEXT,'session_id',$8::TEXT,'participation_status',$9::TEXT,'row_count',$10::BIGINT,'purpose','activity_coordination','masked',true),$11,$11)`, uuid.New(), catalog.tenantID, principal.PrincipalID, requestID, principal.IdentityLinkID.String(), nullableUUID(filter.SeriesID), nullableUUID(filter.InstanceID), nullableUUID(filter.SessionID), filter.ParticipationState, result.Total, result.AsOf)
	if err != nil {
		return xiangwanadmin.RegistrationExport{}, fmt.Errorf("audit masked registration export: %w", err)
	}
	if err = tx.Commit(); err != nil {
		return xiangwanadmin.RegistrationExport{}, err
	}
	return result, nil
}
