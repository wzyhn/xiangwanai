package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/requestctx"
	"github.com/google/uuid"
)

// Read names and phones from the same immutable registration snapshot used by
// the roster, with an exact tenant join. Lists expose only masked projections.
func (catalog *Catalog) maskedRecordContacts(ctx context.Context, tx *sql.Tx, ids []uuid.UUID) (map[uuid.UUID]xiangwanadmin.RegistrationContact, error) {
	result := make(map[uuid.UUID]xiangwanadmin.RegistrationContact)
	if len(ids) == 0 {
		return result, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT registration_id, contact_name, contact_phone_e164
 FROM xiangwan_registration_snapshots WHERE tenant_id=$1 AND registration_id=ANY($2::UUID[])`, catalog.tenantID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var value xiangwanadmin.RegistrationContact
		if err = rows.Scan(&id, &value.Name, &value.Phone); err != nil {
			return nil, err
		}
		value.Name = maskContactName(value.Name)
		value.Phone = maskContactPhone(value.Phone)
		result[id] = value
	}
	return result, rows.Err()
}

func (catalog *Catalog) GetRecordContact(ctx context.Context, principal xiangwanadmin.Principal, kind string, id uuid.UUID, purpose string) (xiangwanadmin.RecordContact, error) {
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil || id == uuid.Nil ||
		(kind != "order" && kind != "refund") || purpose != "activity_coordination" {
		return xiangwanadmin.RecordContact{}, xiangwanadmin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return xiangwanadmin.RecordContact{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = catalog.lockSensitiveReadGeneration(ctx, tx); err != nil {
		return xiangwanadmin.RecordContact{}, err
	}
	if kind == "order" {
		err = catalog.authorizer.lockActivityOperatorIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID)
		if errors.Is(err, xiangwanadmin.ErrScopeForbidden) {
			err = catalog.authorizer.require(ctx, tx, principal.PrincipalID, &principal.IdentityLinkID, string(xiangwanadmin.CapabilityFinance), nil)
		}
	} else {
		err = catalog.authorizer.require(ctx, tx, principal.PrincipalID, &principal.IdentityLinkID, string(xiangwanadmin.CapabilityFinance), nil)
	}
	if err != nil {
		return xiangwanadmin.RecordContact{}, err
	}
	table := "xiangwan_orders"
	if kind == "refund" {
		table = "xiangwan_refund_cases"
	}
	var result xiangwanadmin.RecordContact
	err = tx.QueryRowContext(ctx, `SELECT record.registration_id,COALESCE(snapshot.contact_name,''),COALESCE(snapshot.contact_phone_e164,'')
 FROM `+table+` AS record LEFT JOIN xiangwan_registration_snapshots AS snapshot
 ON snapshot.tenant_id=record.tenant_id AND snapshot.registration_id=record.registration_id
 WHERE record.tenant_id=$1 AND record.id=$2`, catalog.tenantID, id).Scan(&result.RegistrationID, &result.Name, &result.Phone)
	if errors.Is(err, sql.ErrNoRows) {
		return xiangwanadmin.RecordContact{}, xiangwanadmin.ErrTargetNotFound
	}
	if err != nil {
		return xiangwanadmin.RecordContact{}, err
	}
	requestID := requestctx.RequestID(ctx)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	now := catalog.now().UTC()
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,jsonb_build_object('identity_link_id',$8::TEXT,'purpose',$9::TEXT),$10,$10)`, uuid.New(), catalog.tenantID, principal.PrincipalID, kind+".contact_read", kind, id, requestID, principal.IdentityLinkID.String(), purpose, now)
	if err != nil {
		return xiangwanadmin.RecordContact{}, fmt.Errorf("audit record contact read: %w", err)
	}
	if err = tx.Commit(); err != nil {
		return xiangwanadmin.RecordContact{}, err
	}
	return result, nil
}

func (catalog *Catalog) lockSensitiveReadGeneration(ctx context.Context, tx *sql.Tx) error {
	var epoch int64
	err := tx.QueryRowContext(ctx, `SELECT write_epoch FROM xiangwan_runtime_generations
 WHERE singleton_id=1 AND scope_key='wq-xiangwan' AND tenant_id=$1 AND active_generation_id=$2
 AND write_epoch>0 AND bootstrap_completed_at IS NOT NULL FOR SHARE`, catalog.tenantID, catalog.generationID).Scan(&epoch)
	if errors.Is(err, sql.ErrNoRows) {
		return xiangwanadmin.ErrVersionConflict
	}
	return err
}
