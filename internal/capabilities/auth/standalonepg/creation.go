package standalonepg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// PrincipalCreation contains only Auth's initial WeChat principal facts.
// Tenant assignment and the initial activity observation remain caller policy.
type PrincipalCreation struct {
	ID              uuid.UUID
	PrimaryTenantID *uuid.UUID
	CreatedAt       time.Time
	LastActiveAt    *time.Time
}

// principalCreationExecutor adds only the readback needed by initial Principal
// creation. Other standalone writes keep their original Exec-only interface.
type principalCreationExecutor interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// principalCreationFailure keeps driver details out of the public error text
// while preserving error identity, including PostgreSQL 23505, for callers.
type principalCreationFailure struct{ cause error }

func (failure *principalCreationFailure) Error() string { return "create Auth Principal failed" }
func (failure *principalCreationFailure) Unwrap() error { return failure.cause }

// CreatePrincipal inserts on the supplied caller transaction.
// It never begins or commits a transaction; callers compose the identity link
// and their product generation fence in the same atomic boundary.
func CreatePrincipal(ctx context.Context, executor principalCreationExecutor, in PrincipalCreation) error {
	if ctx == nil || executor == nil || in.ID == uuid.Nil || in.CreatedAt.IsZero() ||
		(in.PrimaryTenantID != nil && *in.PrimaryTenantID == uuid.Nil) ||
		(in.LastActiveAt != nil && in.LastActiveAt.IsZero()) {
		return ErrInvalidWriter
	}
	// Omitting role/status lets a limited runtime INSERT omit those authority
	// columns. Verify the actual database defaults in the same statement; any
	// mismatch must roll back the caller transaction before an identity link or
	// product receipt can commit. No role is trusted from a request payload.
	var role, status string
	err := executor.QueryRowContext(ctx, `
INSERT INTO principals (
    id, nickname, avatar_url, primary_tenant_id,
    last_active_at, created_at, updated_at
) VALUES ($1, '', '', $2, $3, $4, $4)
RETURNING role, status
`, in.ID, in.PrimaryTenantID, in.LastActiveAt, in.CreatedAt).Scan(&role, &status)
	if err != nil {
		return &principalCreationFailure{cause: err}
	}
	if role != "student" || status != "active" {
		return errors.New("create Auth Principal rejected: database initial identity defaults mismatch")
	}
	return nil
}

type WeChatIdentityCreation struct {
	ID          uuid.UUID
	PrincipalID uuid.UUID
	AppID       string
	OpenID      string
	UnionID     string
	CreatedAt   time.Time
}

// CreateWeChatIdentity stores already-normalized identity keys. It preserves
// PostgreSQL uniqueness errors so the caller can roll back and retry resolution.
// Union ownership checks and advisory locks still belong to login orchestration.
func CreateWeChatIdentity(ctx context.Context, executor sqlExecutor, in WeChatIdentityCreation) error {
	if ctx == nil || executor == nil || in.ID == uuid.Nil || in.PrincipalID == uuid.Nil ||
		in.CreatedAt.IsZero() || in.AppID == "" || in.OpenID == "" ||
		strings.TrimSpace(in.AppID) != in.AppID || strings.TrimSpace(in.OpenID) != in.OpenID ||
		strings.TrimSpace(in.UnionID) != in.UnionID {
		return ErrInvalidWriter
	}
	result, err := executor.ExecContext(ctx, `
INSERT INTO identity_links (
    id, principal_id, provider, provider_id, app_id, union_id,
    metadata, created_at
) VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, $7)
`, in.ID, in.PrincipalID, weChatProvider, in.OpenID, in.AppID,
		nullableString(in.UnionID), in.CreatedAt)
	if err != nil {
		return fmt.Errorf("create Auth WeChat identity link: %w", err)
	}
	return requireOneRow(result)
}
