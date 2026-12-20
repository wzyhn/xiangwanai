package resourcepostgres

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	contentstandalonepg "github.com/wzyhn/xiangwanai/internal/capabilities/content/standalonepg"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/google/uuid"
)

type workState struct {
	resource.Work
	EverPublished   bool
	PublicSortOrder int
}

func readWorkAt(ctx context.Context, tx *sql.Tx, tenant, id uuid.UUID, version int64) (workState, error) {
	var result workState
	var published uuid.NullUUID
	var publicVersion sql.NullInt64
	var deleted sql.NullTime
	err := tx.QueryRowContext(ctx, `SELECT v.work_id,v.version,v.instance_id,i.title,i.version,v.author_id,COALESCE(NULLIF(p.nickname,''),'微信用户'),COALESCE(p.avatar_url,''),
 v.kind,v.cover_image_url,v.sort_order,v.public_sort_order,v.draft_relation_id,v.published_relation_id,v.published_version,v.ever_published,v.deleted_at,v.created_at
 FROM xiangwan_work_versions v JOIN xiangwan_activity_instances i ON i.tenant_id=v.tenant_id AND i.id=v.instance_id
 JOIN principals p ON p.id=v.author_id
 WHERE v.tenant_id=$1 AND v.work_id=$2 AND v.version=CASE WHEN $3::bigint>0 THEN $3 ELSE (SELECT version FROM xiangwan_works WHERE tenant_id=$1 AND work_id=$2) END`, tenant, id, version).Scan(
		&result.ID, &result.Version, &result.InstanceID, &result.InstanceTitle, &result.ExpectedTargetVersion, &result.AuthorID, &result.AuthorName, &result.AuthorAvatar, &result.Kind, &result.CoverImageURL, &result.SortOrder, &result.PublicSortOrder, &result.DraftRelationID, &published, &publicVersion, &result.EverPublished, &deleted, &result.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return result, resource.ErrReviewResourceConflict
	}
	if err != nil {
		return result, err
	}
	if published.Valid {
		result.PublishedRelationID = &published.UUID
	}
	if publicVersion.Valid {
		result.PublishedVersion = &publicVersion.Int64
	}
	if deleted.Valid {
		result.DeletedAt = &deleted.Time
	}
	result.Status = "draft"
	if result.EverPublished {
		result.Status = "offline"
	}
	if result.PublishedRelationID != nil {
		result.Status = "published"
	}
	if result.DeletedAt != nil {
		result.Status = "deleted"
	}
	relation, err := NewRepository(tx).GetByID(ctx, tenant, result.DraftRelationID)
	if err != nil {
		return result, err
	}
	if relation.Kind != resource.RelationKindExcellentWork || relation.InstanceID != result.InstanceID || relation.SessionID != nil {
		return result, resource.ErrReviewResourceConflict
	}
	reader, err := contentstandalonepg.NewReader(tx)
	if err != nil {
		return result, err
	}
	doc, err := reader.ReadReviewAt(ctx, tenant, relation.CreatedBy, relation.ContentID, relation.ContentRevision)
	if err != nil {
		return result, err
	}
	result.Title = doc.Title
	result.Blocks = managedEditorBlocks(doc.Blocks)
	result.HasUnpublishedChanges = result.PublishedRelationID == nil || *result.PublishedRelationID != result.DraftRelationID
	return result, nil
}

func validWorkQuery(q resource.WorkQuery) bool {
	return q.Page >= 1 && q.Page <= 1000000 && q.PageSize >= 1 && q.PageSize <= 50 && (q.InstanceID == nil || *q.InstanceID != uuid.Nil) && (q.AuthorID == nil || *q.AuthorID != uuid.Nil) && (q.Kind == "" || q.Kind == "image" || q.Kind == "video" || q.Kind == "link") && (q.Status == "" || q.Status == "draft" || q.Status == "published" || q.Status == "offline")
}
func workNullableID(id *uuid.UUID) any {
	if id == nil {
		return nil
	}
	return *id
}
func (writer *ReviewResourceWriter) ListWorks(ctx context.Context, actor resource.WorkActor, q resource.WorkQuery) (resource.WorkPage, error) {
	result := resource.WorkPage{Items: []resource.Work{}, Page: q.Page, PageSize: q.PageSize}
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil || actor.ActorID == uuid.Nil || actor.IdentityLinkID == uuid.Nil || !validWorkQuery(q) {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = writer.authorize(ctx, tx, actor.ActorID, actor.IdentityLinkID); err != nil {
		return result, err
	}
	const from = ` FROM xiangwan_works h JOIN xiangwan_work_versions v ON v.tenant_id=h.tenant_id AND v.work_id=h.work_id AND v.version=h.version
 WHERE h.tenant_id=$1 AND v.deleted_at IS NULL AND ($2::uuid IS NULL OR v.instance_id=$2) AND ($3::uuid IS NULL OR v.author_id=$3) AND ($4='' OR v.kind=$4)
 AND ($5='' OR ($5='published' AND v.published_relation_id IS NOT NULL) OR ($5='draft' AND NOT v.ever_published) OR ($5='offline' AND v.ever_published AND v.published_relation_id IS NULL))`
	args := []any{writer.tenantID, workNullableID(q.InstanceID), workNullableID(q.AuthorID), q.Kind, q.Status}
	if err = tx.QueryRowContext(ctx, "SELECT count(*)"+from, args...).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT v.work_id,v.version"+from+` ORDER BY v.sort_order,v.work_id LIMIT $6 OFFSET $7`, append(args, q.PageSize, (q.Page-1)*q.PageSize)...)
	if err != nil {
		return result, err
	}
	type key struct {
		id      uuid.UUID
		version int64
	}
	keys := []key{}
	for rows.Next() {
		var k key
		if err = rows.Scan(&k.id, &k.version); err != nil {
			_ = rows.Close()
			return result, err
		}
		keys = append(keys, k)
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return result, err
	}
	if err = rows.Close(); err != nil {
		return result, err
	}
	for _, key := range keys {
		item, err := readWorkAt(ctx, tx, writer.tenantID, key.id, key.version)
		if err != nil {
			return result, err
		}
		result.Items = append(result.Items, item.Work)
	}
	if err = workAudit(ctx, tx, writer.tenantID, actor.ActorID, actor.IdentityLinkID, writer.tenantID, "works.list", actor.RequestID, 0); err != nil {
		return result, err
	}
	return result, tx.Commit()
}
func (writer *ReviewResourceWriter) GetWork(ctx context.Context, actor resource.WorkActor, id uuid.UUID) (resource.Work, error) {
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil || id == uuid.Nil {
		return resource.Work{}, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return resource.Work{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = writer.authorize(ctx, tx, actor.ActorID, actor.IdentityLinkID); err != nil {
		return resource.Work{}, err
	}
	item, err := readWorkAt(ctx, tx, writer.tenantID, id, 0)
	if err != nil || item.DeletedAt != nil {
		return resource.Work{}, resource.ErrReviewResourceConflict
	}
	if err = workAudit(ctx, tx, writer.tenantID, actor.ActorID, actor.IdentityLinkID, id, "work.read", actor.RequestID, item.Version); err != nil {
		return item.Work, err
	}
	return item.Work, tx.Commit()
}

func (writer *ReviewResourceWriter) WriteWork(ctx context.Context, c resource.WorkCommand) (result resource.Work, resultErr error) {
	defer func() { resultErr = mapManagedReviewError(resultErr) }()
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil || c.ActorID == uuid.Nil || c.IdentityLinkID == uuid.Nil || c.OperationID == uuid.Nil || c.OperationID.Version() != 4 || c.OperationID.Variant() != uuid.RFC4122 || c.ExpectedVersion < 0 || c.RequestID == "" || len(c.RequestID) > 128 || strings.ContainsAny(c.RequestID, "\r\n\x00") {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	c.Reason = strings.TrimSpace(c.Reason)
	if utf8.RuneCountInString(c.Reason) > 500 || strings.IndexFunc(c.Reason, unicode.IsControl) >= 0 {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	if c.WorkID == uuid.Nil {
		if c.Action != "save" || c.ExpectedVersion != 0 {
			return result, resource.ErrInvalidReviewResourceCommand
		}
		c.WorkID = c.OperationID
	}
	urls := resource.NewReviewWriteURLs(writer.externalDomain)
	var media resource.CreateReviewResourceCommand
	var mediaVerifyErr, policyErr error
	switch c.Action {
	case "save":
		c.Draft.Title = strings.TrimSpace(c.Draft.Title)
		if c.Draft.InstanceID == uuid.Nil || c.Draft.AuthorID == uuid.Nil || c.Draft.ExpectedTargetVersion < 1 || c.Draft.Title == "" || utf8.RuneCountInString(c.Draft.Title) > 160 || strings.IndexFunc(c.Draft.Title, unicode.IsControl) >= 0 || c.Draft.SortOrder < 0 || c.Draft.SortOrder > resource.MaxResourceSortOrder || (c.Draft.Kind != "image" && c.Draft.Kind != "video" && c.Draft.Kind != "link") {
			return result, resource.ErrInvalidReviewResourceCommand
		}
		var ok bool
		c.Draft.CoverImageURL, ok = urls.CanonicalImageURL(strings.TrimSpace(c.Draft.CoverImageURL))
		if !ok {
			return result, resource.ErrReviewResourceExternalLink
		}
		var err error
		c.Draft.Blocks, err = urls.NormalizeBlocks(c.Draft.Blocks)
		if err != nil {
			return result, err
		}
		suitable := false
		for _, b := range c.Draft.Blocks {
			if c.Draft.Kind == "image" && (b.Type == "image_group" || b.File != nil && b.File.Kind == "photo") || c.Draft.Kind == "video" && (b.Type == "video" || b.File != nil && b.File.Kind == "video") || c.Draft.Kind == "link" && b.Type == "link" {
				suitable = true
			}
		}
		if !suitable {
			return result, resource.ErrInvalidReviewResourceCommand
		}
		if policyErr = urls.CheckNewWrite(); policyErr == nil {
			media = managedMediaCommand(resource.ManagedReviewCommand{ActorID: c.ActorID, IdentityLinkID: c.IdentityLinkID, InstanceID: c.Draft.InstanceID, Blocks: c.Draft.Blocks})
			var source uuid.NullUUID
			if c.ExpectedVersion > 0 {
				err := writer.db.QueryRowContext(ctx, `SELECT draft_relation_id FROM xiangwan_work_versions WHERE tenant_id=$1 AND work_id=$2 AND version=$3`, writer.tenantID, c.WorkID, c.ExpectedVersion).Scan(&source)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return result, err
				}
			}
			var sourceID *uuid.UUID
			if source.Valid {
				sourceID = &source.UUID
			}
			media, mediaVerifyErr = writer.resolveRetainedMedia(ctx, sourceID, media)
			if mediaVerifyErr == nil {
				mediaVerifyErr = writer.verifyReviewFiles(ctx, media)
			}
		}
	case "publish", "unpublish", "delete":
		if c.ExpectedVersion < 1 || c.Reason == "" {
			return result, resource.ErrInvalidReviewResourceCommand
		}
	case "sort":
		if c.ExpectedVersion < 1 || c.SortOrder < 0 || c.SortOrder > resource.MaxResourceSortOrder {
			return result, resource.ErrInvalidReviewResourceCommand
		}
	default:
		return result, resource.ErrInvalidReviewResourceCommand
	}
	digest := managedDigest(struct {
		Work           uuid.UUID
		Action, Reason string
		Version        int64
		Draft          resource.WorkDraft
		Sort           int
	}{c.WorkID, c.Action, c.Reason, c.ExpectedVersion, c.Draft, c.SortOrder})
	tx, err := writer.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = lockReviewOperation(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{ActorID: c.ActorID, OperationID: c.OperationID}); err != nil {
		return result, err
	}
	if err = writer.authorize(ctx, tx, c.ActorID, c.IdentityLinkID); err != nil {
		return result, err
	}
	var oldID uuid.UUID
	var oldVersion int64
	var oldDigest string
	err = tx.QueryRowContext(ctx, `SELECT work_id,version,request_digest FROM xiangwan_work_versions WHERE tenant_id=$1 AND actor_id=$2 AND operation_id=$3`, writer.tenantID, c.ActorID, c.OperationID).Scan(&oldID, &oldVersion, &oldDigest)
	if err == nil {
		if oldID != c.WorkID || oldDigest != digest {
			return result, resource.ErrReviewResourceConflict
		}
		item, err := readWorkAt(ctx, tx, writer.tenantID, oldID, oldVersion)
		if err != nil {
			return result, err
		}
		return item.Work, tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}
	if policyErr != nil {
		return result, policyErr
	}
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "xiangwan:work:"+writer.tenantID.String()+":"+c.WorkID.String()); err != nil {
		return result, err
	}
	current := workState{Work: resource.Work{ID: c.WorkID}}
	if c.ExpectedVersion > 0 {
		current, err = readWorkAt(ctx, tx, writer.tenantID, c.WorkID, 0)
		if err != nil {
			return result, err
		}
		if current.Version != c.ExpectedVersion || current.DeletedAt != nil {
			return result, resource.ErrWorkVersionConflict
		}
	} else {
		var exists bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_works WHERE tenant_id=$1 AND work_id=$2)`, writer.tenantID, c.WorkID).Scan(&exists); err != nil {
			return result, err
		}
		if exists {
			return result, resource.ErrWorkVersionConflict
		}
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	if c.Action == "save" {
		if mediaVerifyErr != nil {
			return result, mediaVerifyErr
		}
		target, err := activitypostgres.CompleteEndedReviewTarget(ctx, tx, writer.tenantID, c.Draft.InstanceID, c.Draft.ExpectedTargetVersion, now)
		if err != nil {
			return result, err
		}
		if err = lockReviewTarget(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{InstanceID: c.Draft.InstanceID, ExpectedTargetVersion: target}); err != nil {
			return result, err
		}
		var author bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM principals p WHERE p.id=$2 AND p.status='active' AND p.deleted_at IS NULL AND (EXISTS(SELECT 1 FROM xiangwan_registration_contact_defaults d WHERE d.tenant_id=$1 AND d.principal_id=p.id) OR EXISTS(SELECT 1 FROM xiangwan_registrations r WHERE r.tenant_id=$1 AND r.principal_id=p.id) OR EXISTS(SELECT 1 FROM xiangwan_consumer_profile_candidates d WHERE d.tenant_id=$1 AND d.principal_id=p.id)))`, writer.tenantID, c.Draft.AuthorID).Scan(&author); err != nil {
			return result, err
		}
		if !author {
			return result, resource.ErrReviewResourceConflict
		}
		if err = lockManagedImages(ctx, tx, append(append([]resource.ReviewEditorBlock{}, c.Draft.Blocks...), resource.ReviewEditorBlock{Type: "image_group", Images: []resource.ReviewEditorImage{{URL: c.Draft.CoverImageURL}}})); err != nil {
			return result, err
		}
		if err = pinReviewFiles(ctx, tx, writer.tenantID, media); err != nil {
			return result, err
		}
		id := uuid.NewSHA1(uuid.NameSpaceURL, []byte("xiangwan/work/"+writer.tenantID.String()+"/"+c.OperationID.String()))
		cw, err := contentstandalonepg.NewWriter(tx)
		if err != nil {
			return result, err
		}
		doc, err := cw.CreateReview(ctx, contentstandalonepg.CreateReviewInput{ID: id, TenantID: writer.tenantID, PrincipalID: c.ActorID, Title: c.Draft.Title, Status: "reviewing", CreatedAt: now, Blocks: managedContentBlocks(id, c.Draft.Blocks)})
		if err != nil {
			return result, err
		}
		var series uuid.UUID
		if err = tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, writer.tenantID, c.Draft.InstanceID).Scan(&series); err != nil {
			return result, err
		}
		relation, err := resource.NewDraft(resource.CreateDraftCommand{TenantID: writer.tenantID, SeriesID: series, InstanceID: c.Draft.InstanceID, Kind: resource.RelationKindExcellentWork, ContentID: doc.ID, ContentRevision: doc.UpdatedAt, AccessPolicy: resource.AccessPolicyPublic, ExpectedTargetVersion: target, CreatedBy: c.ActorID, IdempotencyKey: c.OperationID.String(), CreatedAt: now})
		if err != nil {
			return result, err
		}
		if _, err = NewRepository(tx).CreateDraft(ctx, relation); err != nil {
			return result, err
		}
		current.InstanceID = c.Draft.InstanceID
		current.AuthorID = c.Draft.AuthorID
		current.Kind = c.Draft.Kind
		current.CoverImageURL = c.Draft.CoverImageURL
		current.DraftRelationID = relation.ID
		current.SortOrder = c.Draft.SortOrder
	} else if c.Action == "publish" {
		relation, err := NewRepository(tx).GetByID(ctx, writer.tenantID, current.DraftRelationID)
		if err != nil {
			return result, err
		}
		if err = lockReviewTarget(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{InstanceID: current.InstanceID, ExpectedTargetVersion: relation.ExpectedTargetVersion}); err != nil {
			return result, err
		}
		var already bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_resource_publications WHERE tenant_id=$1 AND relation_id=$2)`, writer.tenantID, relation.ID).Scan(&already); err != nil {
			return result, err
		}
		if !already {
			if err = writer.publishManagedDraft(ctx, tx, resource.ManagedReviewCommand{ActorID: c.ActorID, IdentityLinkID: c.IdentityLinkID, InstanceID: current.InstanceID, ExpectedTargetVersion: relation.ExpectedTargetVersion, OperationID: c.OperationID, ReviewReason: c.Reason}, relation.ID, now, digest); err != nil {
				return result, err
			}
		}
		current.PublishedRelationID = &current.DraftRelationID
		v := current.Version + 1
		current.PublishedVersion = &v
		current.EverPublished = true
		current.PublicSortOrder = current.SortOrder
	} else if c.Action == "unpublish" {
		if current.PublishedRelationID == nil {
			return result, resource.ErrWorkVersionConflict
		}
		current.PublishedRelationID = nil
		current.PublishedVersion = nil
	} else if c.Action == "sort" {
		current.SortOrder = c.SortOrder
		current.PublicSortOrder = c.SortOrder
	} else {
		current.DeletedAt = &now
		current.PublishedRelationID = nil
		current.PublishedVersion = nil
	}
	current.Version++
	current.UpdatedAt = now
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_work_versions(tenant_id,work_id,version,instance_id,author_id,kind,cover_image_url,draft_relation_id,published_relation_id,published_version,sort_order,public_sort_order,ever_published,deleted_at,action,reason,actor_id,identity_link_id,operation_id,request_digest,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`, writer.tenantID, current.ID, current.Version, current.InstanceID, current.AuthorID, current.Kind, current.CoverImageURL, current.DraftRelationID, current.PublishedRelationID, current.PublishedVersion, current.SortOrder, current.PublicSortOrder, current.EverPublished, current.DeletedAt, c.Action, c.Reason, c.ActorID, c.IdentityLinkID, c.OperationID, digest, now)
	if err != nil {
		return result, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_works(tenant_id,work_id,version) VALUES($1,$2,$3) ON CONFLICT(tenant_id,work_id) DO UPDATE SET version=EXCLUDED.version`, writer.tenantID, current.ID, current.Version)
	if err != nil {
		return result, err
	}
	if err = workAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, c.WorkID, "work."+c.Action, c.RequestID, current.Version); err != nil {
		return result, err
	}
	saved, err := readWorkAt(ctx, tx, writer.tenantID, c.WorkID, current.Version)
	if err != nil {
		return result, err
	}
	return saved.Work, tx.Commit()
}

func workAudit(ctx context.Context, tx *sql.Tx, tenant, actor, identity, target uuid.UUID, action, request string, version int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at) VALUES($1,$2,$3,$4,'work',$5,$6,jsonb_build_object('identity_link_id',$7::text,'version',$8::bigint),now(),now())`, uuid.New(), tenant, actor, action, target, request, identity.String(), version)
	return err
}
