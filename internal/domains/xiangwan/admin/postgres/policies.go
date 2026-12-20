package postgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

func (catalog *Catalog) SetPolicyDefaults(values []activity.PublishedPolicy) {
	defaults := map[string]activity.PublishedPolicy{}
	for _, value := range values {
		if activity.ValidManagedPolicyKind(value.Kind) {
			defaults[value.Kind] = value
		}
	}
	catalog.policyDefaults = defaults
}
func (catalog *Catalog) effectivePolicy(item admin.ManagedPolicy) admin.ManagedPolicy {
	base := catalog.policyDefaults[item.Kind]
	item.EffectiveVersion = base.Version
	item.EffectiveContent = base.Content
	if item.PublishedVersion != "" {
		item.EffectiveVersion = item.PublishedVersion
		item.EffectiveContent = item.PublishedContent
		if item.Kind == "cancellation" && base.Content != "" {
			item.EffectiveContent = base.Content + "\n\n活动方补充说明：\n" + item.PublishedContent
		}
	}
	return item
}

func readManagedPolicy(ctx context.Context, tx *sql.Tx, tenant any, kind string) (admin.ManagedPolicy, error) {
	item := admin.ManagedPolicy{Kind: kind, History: []admin.PolicyPublication{}}
	err := tx.QueryRowContext(ctx, `SELECT version,draft_content,COALESCE(published_version,''),COALESCE(published_content,'') FROM xiangwan_policy_heads WHERE tenant_id=$1 AND kind=$2`, tenant, kind).Scan(&item.Version, &item.DraftContent, &item.PublishedVersion, &item.PublishedContent)
	if errors.Is(err, sql.ErrNoRows) {
		return item, nil
	}
	if err != nil {
		return item, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT policy_version,content,reason,created_at FROM xiangwan_policy_publications WHERE tenant_id=$1 AND kind=$2 ORDER BY revision DESC LIMIT 20`, tenant, kind)
	if err != nil {
		return item, err
	}
	defer rows.Close()
	for rows.Next() {
		var h admin.PolicyPublication
		if err = rows.Scan(&h.Version, &h.Content, &h.Reason, &h.PublishedAt); err != nil {
			return item, err
		}
		item.History = append(item.History, h)
	}
	return item, rows.Err()
}
func (catalog *Catalog) ListPolicies(ctx context.Context, principal admin.Principal) ([]admin.ManagedPolicy, error) {
	if !catalog.valid(ctx) {
		return nil, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = catalog.authorizer.RequireSuperAdminIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID); err != nil {
		return nil, err
	}
	result := []admin.ManagedPolicy{}
	for _, kind := range []string{"privacy", "manual_contact", "user_agreement", "cancellation", "customer_service", "external_links"} {
		item, err := readManagedPolicy(ctx, tx, catalog.tenantID, kind)
		if err != nil {
			return nil, err
		}
		result = append(result, catalog.effectivePolicy(item))
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}
func (catalog *Catalog) ChangePolicy(ctx context.Context, command admin.ChangePolicyCommand) (result admin.ManagedPolicy, resultErr error) {
	kind := "policy." + command.Action
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, kind, "operation", command.OperationID, command.RequestID, resultErr)
	}()
	command.Content = strings.TrimSpace(strings.ReplaceAll(command.Content, "\r\n", "\n"))
	command.Reason = strings.TrimSpace(command.Reason)
	if !catalog.valid(ctx) || !validWriteIdentity(command.ActorID, command.IdentityLinkID, command.OperationID, command.RequestID) || !activity.ValidManagedPolicyKind(command.Kind) || command.ExpectedVersion < 0 || utf8.RuneCountInString(command.Reason) > 500 || strings.IndexFunc(command.Reason, unicode.IsControl) >= 0 {
		return result, admin.ErrInvalidCatalogRequest
	}
	switch command.Action {
	case "draft":
		if utf8.RuneCountInString(command.Content) < 1 || utf8.RuneCountInString(command.Content) > 4000 || strings.IndexFunc(command.Content, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) >= 0 || command.SourceVersion != "" {
			return result, admin.ErrInvalidCatalogRequest
		}
	case "publish":
		if command.Content != "" || command.SourceVersion != "" || command.ExpectedVersion < 1 || command.Reason == "" {
			return result, admin.ErrInvalidCatalogRequest
		}
	case "restore":
		if command.Content != "" || command.SourceVersion == "" || len(command.SourceVersion) > 64 || command.Reason == "" {
			return result, admin.ErrInvalidCatalogRequest
		}
	default:
		return result, admin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		Kind, Content, Reason, Source string
		Version                       int64
	}{command.Kind, command.Content, command.Reason, command.SourceVersion, command.ExpectedVersion})
	if err != nil {
		return result, err
	}
	tx, err := catalog.beginActivityWriteWithIsolation(ctx, command.ActorID, command.IdentityLinkID, command.OperationID, sql.LevelReadCommitted)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = catalog.authorizer.RequireSuperAdminIdentity(ctx, tx, command.ActorID, command.IdentityLinkID); err != nil {
		return result, err
	}
	if receipt, replay, err := readOperation[operationResult[admin.ManagedPolicy]](ctx, tx, catalog.tenantID, command.ActorID, command.OperationID, kind, digest); err != nil {
		return result, err
	} else if replay {
		if err = tx.Commit(); err != nil {
			return result, err
		}
		return receipt.Value, nil
	}
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "xiangwan:policies:"+catalog.tenantID.String()); err != nil {
		return result, err
	}
	current, err := readManagedPolicy(ctx, tx.Tx, catalog.tenantID, command.Kind)
	if err != nil {
		return result, err
	}
	if current.Version != command.ExpectedVersion {
		return result, admin.ErrVersionConflict
	}
	content := command.Content
	if command.Action == "restore" {
		err = tx.QueryRowContext(ctx, `SELECT content FROM xiangwan_policy_publications WHERE tenant_id=$1 AND kind=$2 AND policy_version=$3`, catalog.tenantID, command.Kind, command.SourceVersion).Scan(&content)
		if errors.Is(err, sql.ErrNoRows) {
			return result, admin.ErrTargetNotFound
		}
		if err != nil {
			return result, err
		}
	}
	now := catalog.now().UTC()
	next := current.Version + 1
	if command.Action == "publish" {
		if current.DraftContent == "" {
			return result, admin.ErrInvalidCatalogRequest
		}
		var epoch int64
		if err = tx.QueryRowContext(ctx, `UPDATE xiangwan_policy_epochs SET version=version+1 WHERE tenant_id=$1 RETURNING version`, catalog.tenantID).Scan(&epoch); err != nil {
			return result, err
		}
		version := fmt.Sprintf("%s-%s-r%d", command.Kind, now.In(time.FixedZone("Asia/Shanghai", 8*60*60)).Format("20060102"), next)
		_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_policy_publications(tenant_id,kind,revision,policy_version,content,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, catalog.tenantID, command.Kind, next, version, current.DraftContent, command.Reason, command.ActorID, now)
		if err == nil {
			_, err = tx.ExecContext(ctx, `UPDATE xiangwan_policy_heads SET version=$3,published_version=$4,published_content=draft_content,updated_by=$5,updated_at=$6 WHERE tenant_id=$1 AND kind=$2`, catalog.tenantID, command.Kind, next, version, command.ActorID, now)
		}
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_policy_heads(tenant_id,kind,version,draft_content,updated_by,updated_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,kind) DO UPDATE SET version=EXCLUDED.version,draft_content=EXCLUDED.draft_content,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`, catalog.tenantID, command.Kind, next, content, command.ActorID, now)
	}
	if err != nil {
		return result, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_policy_revisions(tenant_id,kind,revision,action,content,source_version,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, catalog.tenantID, command.Kind, next, command.Action, func() string {
		if command.Action == "publish" {
			return current.DraftContent
		}
		return content
	}(), command.SourceVersion, command.Reason, command.ActorID, now)
	if err != nil {
		return result, err
	}
	result, err = readManagedPolicy(ctx, tx.Tx, catalog.tenantID, command.Kind)
	if err != nil {
		return result, err
	}
	result = catalog.effectivePolicy(result)
	if err = writeOperationAndAudit(ctx, tx, catalog.tenantID, command.ActorID, command.IdentityLinkID, command.OperationID, kind, digest, operationResult[admin.ManagedPolicy]{Value: result}, command.OperationID, next, command.RequestID, now); err != nil {
		return result, err
	}
	if err = tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
