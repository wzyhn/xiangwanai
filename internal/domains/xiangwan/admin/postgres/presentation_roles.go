package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

func lockPresentationRoles(ctx context.Context, tx activitypostgres.DBTX, tenantID uuid.UUID) error {
	_, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "xiangwan:presentation-roles:"+tenantID.String())
	return err
}

func readPresentationRoles(ctx context.Context, tx activitypostgres.DBTX, tenantID uuid.UUID) ([]admin.PresentationRole, error) {
	rows, err := tx.QueryContext(ctx, `WITH builtins(code,name,position) AS (VALUES
 ('leader','本场领队',1),('host','主持人',2),('speaker','分享嘉宾',3),
 ('invited_guest','特邀嘉宾',4),('partner','协办伙伴',5),('other','其他',6)),
 catalogue AS (
 SELECT b.code,COALESCE(r.name,b.name) name,COALESCE(r.active,true) active,COALESCE(r.version,1) version,b.position
 FROM builtins b LEFT JOIN xiangwan_presentation_roles r ON r.tenant_id=$1 AND r.code=b.code
 WHERE r.deleted_at IS NULL
 UNION ALL SELECT code,name,active,version,100 FROM xiangwan_presentation_roles
 WHERE tenant_id=$1 AND code LIKE 'custom_%' AND deleted_at IS NULL)
 SELECT c.code,c.name,c.active,c.version,
 (SELECT count(*) FROM xiangwan_instance_leader_versions v CROSS JOIN LATERAL jsonb_array_elements(v.items) i WHERE v.tenant_id=$1 AND i->>'role'=c.code)
 FROM catalogue c ORDER BY c.position,c.name,c.code`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []admin.PresentationRole{}
	for rows.Next() {
		var item admin.PresentationRole
		if err := rows.Scan(&item.Code, &item.Name, &item.Active, &item.Version, &item.ReferenceCount); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (catalog *Catalog) ListPresentationRoles(ctx context.Context, principal admin.Principal) ([]admin.PresentationRole, error) {
	if !catalog.valid(ctx) {
		return nil, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	items, err := readPresentationRoles(ctx, tx, catalog.tenantID)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return items, nil
}

func (catalog *Catalog) ChangePresentationRole(ctx context.Context, command admin.ChangePresentationRoleCommand) (result admin.PresentationRole, resultErr error) {
	kind := "presentation_role." + command.Action
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, kind, "operation", command.OperationID, command.RequestID, resultErr)
	}()
	command.Name = strings.TrimSpace(command.Name)
	if !catalog.valid(ctx) || !validWriteIdentity(command.ActorID, command.IdentityLinkID, command.OperationID, command.RequestID) {
		return result, admin.ErrInvalidCatalogRequest
	}
	switch command.Action {
	case "create":
		if command.Code != "" || command.ExpectedVersion != 0 {
			return result, admin.ErrInvalidCatalogRequest
		}
	case "update", "delete":
		if !people.ValidPresentationRole(command.Code) || command.ExpectedVersion < 1 {
			return result, admin.ErrInvalidCatalogRequest
		}
	default:
		return result, admin.ErrInvalidCatalogRequest
	}
	if command.Action != "delete" && (utf8.RuneCountInString(command.Name) < 1 || utf8.RuneCountInString(command.Name) > 40 || strings.IndexFunc(command.Name, unicode.IsControl) >= 0) {
		return result, admin.ErrInvalidCatalogRequest
	}
	if command.Action == "delete" && command.Name != "" {
		return result, admin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		Code, Name string
		Active     bool
		Version    int64
	}{command.Code, command.Name, command.Active, command.ExpectedVersion})
	if err != nil {
		return result, err
	}
	tx, err := catalog.beginActivityWriteWithIsolation(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, sql.LevelSerializable)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if receipt, replay, err := readOperation[operationResult[admin.PresentationRole]](ctx, tx, catalog.tenantID, command.ActorID, command.OperationID, kind, digest); err != nil {
		return result, err
	} else if replay {
		if err = tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	if err = lockPresentationRoles(ctx, tx, catalog.tenantID); err != nil {
		return result, err
	}
	items, err := readPresentationRoles(ctx, tx, catalog.tenantID)
	if err != nil {
		return result, err
	}
	if command.Action == "create" {
		result = admin.PresentationRole{Code: "custom_" + strings.ReplaceAll(command.OperationID.String(), "-", ""), Name: command.Name, Active: true, Version: 1}
	} else {
		found := false
		for _, item := range items {
			if item.Code == command.Code {
				result = item
				found = true
				break
			}
		}
		if !found {
			return result, admin.ErrTargetNotFound
		}
		if result.Version != command.ExpectedVersion {
			return result, admin.ErrVersionConflict
		}
		if command.Action == "delete" && result.ReferenceCount != 0 {
			return result, admin.ErrVersionConflict
		}
		result.Version++
		if command.Action == "update" {
			result.Name = command.Name
			result.Active = command.Active
		} else {
			result.Active = false
		}
	}
	if command.Action != "delete" {
		for _, item := range items {
			if item.Code != result.Code && strings.EqualFold(item.Name, result.Name) {
				return result, admin.ErrVersionConflict
			}
		}
	}
	var deletedAt any
	if command.Action == "delete" {
		deletedAt = catalog.now().UTC()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_presentation_roles(tenant_id,code,name,active,version,deleted_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7)
 ON CONFLICT(tenant_id,code) DO UPDATE SET name=EXCLUDED.name,active=EXCLUDED.active,version=EXCLUDED.version,deleted_at=EXCLUDED.deleted_at,updated_at=EXCLUDED.updated_at`, catalog.tenantID, result.Code, result.Name, result.Active, result.Version, deletedAt, catalog.now().UTC())
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return result, admin.ErrVersionConflict
		}
		return result, err
	}
	if err = writeOperationAndAudit(ctx, tx, catalog.tenantID, command.ActorID, command.IdentityLinkID, command.OperationID, kind, digest, operationResult[admin.PresentationRole]{Value: result}, command.OperationID, result.Version, command.RequestID, catalog.now().UTC()); err != nil {
		return result, err
	}
	if err = tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

// Resolve labels on the server and freeze them in the immutable roster. A
// disabled role may remain on the same person, but cannot be newly assigned.
func (catalog *Catalog) resolvePresentationRoles(ctx context.Context, tx *sql.Tx, instanceID uuid.UUID, items []people.LeaderAssignment) ([]people.LeaderAssignment, error) {
	if err := lockPresentationRoles(ctx, tx, catalog.tenantID); err != nil {
		return nil, err
	}
	roles, err := readPresentationRoles(ctx, tx, catalog.tenantID)
	if err != nil {
		return nil, err
	}
	var previousRaw []byte
	err = tx.QueryRowContext(ctx, `SELECT items FROM xiangwan_instance_leader_versions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1`, catalog.tenantID, instanceID).Scan(&previousRaw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	previous := []people.LeaderAssignment{}
	if len(previousRaw) > 0 {
		if err = json.Unmarshal(previousRaw, &previous); err != nil {
			return nil, err
		}
	}
	result := append([]people.LeaderAssignment{}, items...)
	for i, item := range result {
		found := false
		for _, role := range roles {
			if role.Code != item.Role {
				continue
			}
			found = true
			if !role.Active {
				retained := false
				for _, old := range previous {
					if old.UserID == item.UserID && old.Role == item.Role {
						result[i].RoleName = people.PresentationAssignmentLabel(old.Role, old.RoleName)
						retained = true
						break
					}
				}
				if !retained {
					return nil, admin.ErrVersionConflict
				}
			} else {
				result[i].RoleName = role.Name
			}
			break
		}
		if !found {
			return nil, admin.ErrInvalidCatalogRequest
		}
	}
	return result, nil
}
