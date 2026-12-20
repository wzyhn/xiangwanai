package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

// Selection and removal share a tenant fence. A concurrent Series creation
// cannot pass its membership check while a type is being removed.
func lockActivityTypeCatalogue(ctx context.Context, tx activitypostgres.DBTX, tenantID uuid.UUID) error {
	_, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "xiangwan:activity-types:"+tenantID.String())
	return err
}

func requireActivityType(ctx context.Context, tx activitypostgres.DBTX, tenantID uuid.UUID, code activity.ActivityType) error {
	if err := lockActivityTypeCatalogue(ctx, tx, tenantID); err != nil {
		return err
	}
	items, err := activitypostgres.NewRepository(tx).ListActivityTypes(ctx, tenantID)
	if err != nil {
		return err
	}
	for _, item := range items {
		if item.Code == code {
			return nil
		}
	}
	return xiangwanadmin.ErrInvalidCatalogRequest
}

func activityTypeUsage(ctx context.Context, tx activitypostgres.DBTX, tenantID uuid.UUID) (map[activity.ActivityType][2]int64, error) {
	rows, err := tx.QueryContext(ctx, `
WITH refs AS (
 SELECT activity_type AS code,1 AS series_ref FROM xiangwan_activity_series WHERE tenant_id=$1 AND activity_type IS NOT NULL
 UNION ALL SELECT activity_type,0 FROM xiangwan_activity_instances WHERE tenant_id=$1 AND activity_type IS NOT NULL
 UNION ALL SELECT scope_activity_type,0 FROM xiangwan_coupons WHERE tenant_id=$1 AND scope_type='activity_type'
 UNION ALL SELECT scope_activity_type,0 FROM xiangwan_coupon_grant_policy_versions WHERE tenant_id=$1 AND enabled AND scope_type='activity_type'
)
SELECT code, SUM(series_ref), COUNT(*) FROM refs GROUP BY code`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[activity.ActivityType][2]int64{}
	for rows.Next() {
		var code activity.ActivityType
		var series, refs int64
		if err := rows.Scan(&code, &series, &refs); err != nil {
			return nil, err
		}
		result[code] = [2]int64{series, refs}
	}
	return result, rows.Err()
}

func (catalog *Catalog) ListActivityTypes(ctx context.Context, principal xiangwanadmin.Principal) ([]xiangwanadmin.ManagedActivityType, error) {
	if !catalog.valid(ctx) {
		return nil, xiangwanadmin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	items, err := activitypostgres.NewRepository(tx).ListActivityTypes(ctx, catalog.tenantID)
	if err != nil {
		return nil, err
	}
	usage, err := activityTypeUsage(ctx, tx, catalog.tenantID)
	if err != nil {
		return nil, err
	}
	result := make([]xiangwanadmin.ManagedActivityType, 0, len(items))
	for _, item := range items {
		counts := usage[item.Code]
		result = append(result, xiangwanadmin.ManagedActivityType{ActivityTypeDefinition: item, SeriesCount: counts[0], ReferenceCount: counts[1]})
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}

func (catalog *Catalog) ChangeActivityType(ctx context.Context, command xiangwanadmin.ChangeActivityTypeCommand) (result xiangwanadmin.ManagedActivityType, resultErr error) {
	kind := "activity_type." + command.Action
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, kind, "operation", command.OperationID, command.RequestID, resultErr)
	}()
	command.Name = strings.TrimSpace(command.Name)
	if !catalog.valid(ctx) || !validWriteIdentity(command.ActorID, command.IdentityLinkID, command.OperationID, command.RequestID) {
		return result, xiangwanadmin.ErrInvalidCatalogRequest
	}
	switch command.Action {
	case "create":
		if command.Code != "" || command.ExpectedVersion != 0 || utf8.RuneCountInString(command.Name) < 1 || utf8.RuneCountInString(command.Name) > 40 || strings.IndexFunc(command.Name, unicode.IsControl) >= 0 {
			return result, xiangwanadmin.ErrInvalidCatalogRequest
		}
	case "delete":
		if !activity.ValidActivityType(command.Code) || command.ExpectedVersion < 1 || command.Name != "" {
			return result, xiangwanadmin.ErrInvalidCatalogRequest
		}
	default:
		return result, xiangwanadmin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		Code    activity.ActivityType
		Name    string
		Version int64
	}{command.Code, command.Name, command.ExpectedVersion})
	if err != nil {
		return result, err
	}
	// Reads after the catalogue fence must see references committed by a
	// writer we waited for. Generation and identity retain their row locks.
	tx, err := catalog.beginActivityWriteWithIsolation(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, sql.LevelReadCommitted)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if receipt, replay, err := readOperation[operationResult[xiangwanadmin.ManagedActivityType]](ctx, tx, catalog.tenantID, command.ActorID, command.OperationID, kind, digest); err != nil {
		return result, err
	} else if replay {
		if err := tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	if err := lockActivityTypeCatalogue(ctx, tx, catalog.tenantID); err != nil {
		return result, err
	}
	items, err := activitypostgres.NewRepository(tx).ListActivityTypes(ctx, catalog.tenantID)
	if err != nil {
		return result, err
	}
	now := catalog.now().UTC()
	if command.Action == "create" {
		for _, item := range items {
			if strings.EqualFold(item.Name, command.Name) {
				return result, xiangwanadmin.ErrVersionConflict
			}
		}
		result.ActivityTypeDefinition = activity.ActivityTypeDefinition{Code: activity.ActivityType(strings.ReplaceAll(command.OperationID.String(), "-", "")), Name: command.Name, Version: 1}
		_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_activity_types(tenant_id,code,name,version,created_at,updated_at) VALUES($1,$2,$3,1,$4,$4)`, catalog.tenantID, result.Code, result.Name, now)
	} else {
		found := false
		for _, item := range items {
			if item.Code == command.Code {
				result.ActivityTypeDefinition = item
				found = true
				break
			}
		}
		if !found {
			return result, xiangwanadmin.ErrTargetNotFound
		}
		if result.Version != command.ExpectedVersion {
			return result, xiangwanadmin.ErrVersionConflict
		}
		usage, usageErr := activityTypeUsage(ctx, tx, catalog.tenantID)
		if usageErr != nil {
			return result, usageErr
		}
		if usage[command.Code][1] > 0 {
			return result, xiangwanadmin.ErrVersionConflict
		}
		result.Version++
		_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_activity_types(tenant_id,code,name,version,deleted_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5,$5) ON CONFLICT(tenant_id,code) DO UPDATE SET version=EXCLUDED.version,deleted_at=EXCLUDED.deleted_at,updated_at=EXCLUDED.updated_at`, catalog.tenantID, result.Code, result.Name, result.Version, now)
	}
	if err != nil {
		var pgError *pgconn.PgError
		if errors.As(err, &pgError) && pgError.Code == "23505" {
			return result, xiangwanadmin.ErrVersionConflict
		}
		return result, fmt.Errorf("change activity type: %w", err)
	}
	if err := writeOperationAndAudit(ctx, tx, catalog.tenantID, command.ActorID, command.IdentityLinkID, command.OperationID, kind, digest, operationResult[xiangwanadmin.ManagedActivityType]{Value: result}, command.OperationID, result.Version, command.RequestID, now); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
