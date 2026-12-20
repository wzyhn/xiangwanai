package resourcepostgres

import (
	contentstandalonepg "github.com/wzyhn/xiangwanai/internal/capabilities/content/standalonepg"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

func managedDigest(value any) string {
	raw, _ := json.Marshal(value)
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:])
}

func managedReviewWriteDigest(command resource.ManagedReviewCommand) string {
	return managedDigest(struct {
		Action          string
		Instance        uuid.UUID
		Version, Target int64
		Title           string
		Blocks          []resource.ReviewEditorBlock
		PreviewToken    string `json:",omitempty"`
	}{command.Action, command.InstanceID, command.ExpectedVersion, command.ExpectedTargetVersion, command.Title, command.Blocks, command.ExpectedPreviewToken})
}
func managedStateAt(ctx context.Context, tx *sql.Tx, tenant, instance uuid.UUID, version int64) (resource.ManagedReviewState, error) {
	state := resource.ManagedReviewState{Blocks: []resource.ReviewEditorBlock{}}
	var draft, published uuid.NullUUID
	err := tx.QueryRowContext(ctx, `SELECT version,draft_relation_id,published_relation_id FROM xiangwan_review_state_versions WHERE tenant_id=$1 AND instance_id=$2 AND ($3::bigint=0 OR version=$3) ORDER BY version DESC LIMIT 1`, tenant, instance, version).Scan(&state.Version, &draft, &published)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	if draft.Valid {
		state.DraftRelationID = &draft.UUID
	}
	if published.Valid {
		state.PublishedRelationID = &published.UUID
	}
	state.HasUnpublishedChanges = draft.Valid && (!published.Valid || draft.UUID != published.UUID)
	return state, nil
}
func hydrateManagedState(ctx context.Context, tx *sql.Tx, tenant, instance uuid.UUID, state resource.ManagedReviewState, withPreview bool) (resource.ManagedReviewState, error) {
	state.HasUnpublishedChanges = state.DraftRelationID != nil && (state.PublishedRelationID == nil || *state.DraftRelationID != *state.PublishedRelationID)
	if err := tx.QueryRowContext(ctx, `SELECT version FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, tenant, instance).Scan(&state.ExpectedTargetVersion); err != nil {
		return state, resource.ErrReviewResourceConflict
	}
	if state.DraftRelationID == nil {
		return state, nil
	}
	relation, err := NewRepository(tx).GetByID(ctx, tenant, *state.DraftRelationID)
	if err != nil {
		return state, err
	}
	if relation.InstanceID != instance || relation.SessionID != nil {
		return state, resource.ErrReviewResourceConflict
	}
	reader, err := contentstandalonepg.NewReader(tx)
	if err != nil {
		return state, err
	}
	doc, err := reader.ReadReviewAt(ctx, tenant, relation.CreatedBy, relation.ContentID, relation.ContentRevision)
	if err != nil {
		return state, err
	}
	state.Title = doc.Title
	state.Blocks = managedEditorBlocks(doc.Blocks)
	if withPreview {
		plan, err := planManagedPhotoCuration(ctx, tx, tenant, instance, state)
		if err != nil {
			return state, err
		}
		blocks, err := projectManagedReviewPreview(doc.Blocks, plan)
		if err != nil {
			return state, err
		}
		state.PublicationPreview = &resource.ManagedReviewPublicationPreview{Token: plan.token(instance, state), Blocks: blocks}
	}
	return state, nil
}

// Like the public query, planned photos fill the original image slots and
// other blocks keep their positions. Preserve the selected photo's own label.
func projectManagedReviewPreview(blocks []contentstandalonepg.ReviewBlock, photoPlan managedPhotoPlan) ([]resource.ManagedReviewPreviewBlock, error) {
	images := make(map[uuid.UUID]contentstandalonepg.ReviewBlock)
	for _, block := range blocks {
		if block.Type == "image" {
			images[block.ID] = block
		}
	}
	if len(photoPlan.Ordered) > len(images) {
		return nil, resource.ErrReviewResourceConflict
	}
	result := make([]resource.ManagedReviewPreviewBlock, 0, len(blocks))
	nextPhoto := 0
	for _, block := range blocks {
		if block.Type == "image" && photoPlan.Ordered != nil {
			if nextPhoto == len(photoPlan.Ordered) {
				continue
			}
			var exists bool
			block, exists = images[photoPlan.Ordered[nextPhoto]]
			if !exists {
				return nil, resource.ErrReviewResourceConflict
			}
			nextPhoto++
		}
		entry := managedEditorBlocks([]contentstandalonepg.ReviewBlock{block})
		if len(entry) != 1 || entry[0].Type == "" {
			return nil, resource.ErrReviewResourceConflict
		}
		result = append(result, resource.ManagedReviewPreviewBlock{
			ReviewEditorBlock: entry[0],
			IsCover:           photoPlan.Cover != nil && *photoPlan.Cover == block.ID,
		})
	}
	return result, nil
}
func (writer *ReviewResourceWriter) ReadManagedReview(ctx context.Context, c resource.ReviewResourceListCommand) (resource.ManagedReviewState, error) {
	tx, err := writer.managedRead(ctx, c)
	if err != nil {
		return resource.ManagedReviewState{}, err
	}
	defer func() { _ = tx.Rollback() }()
	state, err := managedStateAt(ctx, tx, writer.tenantID, c.InstanceID, 0)
	if err == nil {
		state, err = hydrateManagedState(ctx, tx, writer.tenantID, c.InstanceID, state, c.WithPublicationPreview)
	}
	if err != nil {
		return state, err
	}
	if err = managedAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, c.InstanceID, c.RequestID, "review.read", state.Version); err != nil {
		return state, err
	}
	return state, tx.Commit()
}
func (writer *ReviewResourceWriter) managedRead(ctx context.Context, c resource.ReviewResourceListCommand) (*sql.Tx, error) {
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil || c.ActorID == uuid.Nil || c.IdentityLinkID == uuid.Nil || c.InstanceID == uuid.Nil || c.RequestID == "" {
		return nil, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, err
	}
	if err = writer.authorize(ctx, tx, c.ActorID, c.IdentityLinkID); err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	return tx, nil
}
func managedAudit(ctx context.Context, tx *sql.Tx, tenant, actor, identity, target uuid.UUID, request, action string, version int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at) VALUES($1,$2,$3,$4::text,CASE WHEN $4::text='review.candidates_read' THEN 'series' ELSE 'instance' END,$5,$6,jsonb_build_object('identity_link_id',$7::text,'version',$8::bigint),now(),now())`, uuid.New(), tenant, actor, action, target, request, identity.String(), version)
	return err
}
func (writer *ReviewResourceWriter) WriteManagedReview(ctx context.Context, c resource.ManagedReviewCommand) (result resource.ManagedReviewState, resultErr error) {
	defer func() { resultErr = mapManagedReviewError(resultErr) }()
	empty := resource.ManagedReviewState{}
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil {
		return empty, resource.ErrReviewResourceUnavailable
	}
	if c.ActorID == uuid.Nil || c.IdentityLinkID == uuid.Nil || c.InstanceID == uuid.Nil || c.OperationID == uuid.Nil || c.ExpectedVersion < 0 || c.ExpectedTargetVersion < 1 || strings.TrimSpace(c.RequestID) == "" || len(c.RequestID) > 128 || strings.ContainsAny(c.RequestID, "\r\n\x00") {
		return empty, resource.ErrInvalidReviewResourceCommand
	}
	if c.ExpectedPreviewToken != "" && (c.Action != "publish" || !resource.ValidManagedReviewPreviewToken(c.ExpectedPreviewToken)) {
		return empty, resource.ErrInvalidReviewResourceCommand
	}
	urls := resource.NewReviewWriteURLs(writer.externalDomain)
	if c.Action == "save" {
		var err error
		c.Title = strings.TrimSpace(c.Title)
		if c.Title == "" || len([]rune(c.Title)) > 160 || strings.ContainsAny(c.Title, "\r\n\x00") {
			return empty, resource.ErrInvalidReviewResourceCommand
		}
		c.Blocks, err = urls.NormalizeBlocks(c.Blocks)
		if err != nil {
			return empty, err
		}
	} else if (c.Action != "publish" && c.Action != "unpublish") || c.Title != "" || len(c.Blocks) > 0 {
		return empty, resource.ErrInvalidReviewResourceCommand
	}
	policyErr := urls.CheckNewWrite()
	var mediaVerifyErr error
	mediaCommand := managedMediaCommand(c)
	if c.Action == "save" && policyErr == nil {
		var source uuid.NullUUID
		if c.ExpectedVersion > 0 {
			err := writer.db.QueryRowContext(ctx, `SELECT draft_relation_id FROM xiangwan_review_state_versions WHERE tenant_id=$1 AND instance_id=$2 AND version=$3`, writer.tenantID, c.InstanceID, c.ExpectedVersion).Scan(&source)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return empty, err
			}
		}
		var sourceID *uuid.UUID
		if source.Valid {
			sourceID = &source.UUID
		}
		mediaCommand, mediaVerifyErr = writer.resolveRetainedMedia(ctx, sourceID, mediaCommand)
		if mediaVerifyErr == nil {
			mediaVerifyErr = writer.verifyReviewFiles(ctx, mediaCommand)
		}
	}
	digest := managedReviewWriteDigest(c)
	tx, err := writer.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = lockReviewOperation(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{ActorID: c.ActorID, OperationID: c.OperationID}); err != nil {
		return empty, err
	}
	if err = writer.authorize(ctx, tx, c.ActorID, c.IdentityLinkID); err != nil {
		return empty, err
	}
	var replayInstance uuid.UUID
	var replayVersion int64
	var priorDigest string
	err = tx.QueryRowContext(ctx, `SELECT instance_id,version,request_digest FROM xiangwan_review_state_versions WHERE tenant_id=$1 AND created_by=$2 AND operation_id=$3`, writer.tenantID, c.ActorID, c.OperationID).Scan(&replayInstance, &replayVersion, &priorDigest)
	if err == nil {
		if replayInstance != c.InstanceID || priorDigest != digest {
			return empty, resource.ErrReviewResourceConflict
		}
		state, err := managedStateAt(ctx, tx, writer.tenantID, c.InstanceID, replayVersion)
		if err == nil {
			state, err = hydrateManagedState(ctx, tx, writer.tenantID, c.InstanceID, state, false)
		}
		if err != nil {
			return state, err
		}
		return state, tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return empty, err
	}
	if policyErr != nil {
		return empty, policyErr
	}

	if c.Action == "save" {
		target, err := activitypostgres.CompleteEndedReviewTarget(ctx, tx, writer.tenantID, c.InstanceID, c.ExpectedTargetVersion, time.Now().UTC())
		if err != nil {
			if errors.Is(err, activitypostgres.ErrReviewTargetNotEnded) || errors.Is(err, sql.ErrNoRows) {
				return empty, resource.ErrReviewResourceConflict
			}
			return empty, err
		}
		c.ExpectedTargetVersion = target
	}
	if err = lockReviewTarget(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{InstanceID: c.InstanceID, ExpectedTargetVersion: c.ExpectedTargetVersion}); err != nil {
		return empty, err
	}
	state, err := managedStateAt(ctx, tx, writer.tenantID, c.InstanceID, 0)
	if err != nil {
		return empty, err
	}
	if state.Version != c.ExpectedVersion {
		return empty, resource.ErrReviewResourceConflict
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	if c.Action == "save" {
		if err = lockManagedImages(ctx, tx, c.Blocks); err != nil {
			return empty, err
		}
		media := mediaCommand
		if mediaVerifyErr != nil {
			return empty, mediaVerifyErr
		}
		if err = pinReviewFiles(ctx, tx, writer.tenantID, media); err != nil {
			return empty, err
		}
		contentID := uuid.NewSHA1(uuid.NameSpaceURL, []byte("xiangwan/managed-review/"+writer.tenantID.String()+"/"+c.OperationID.String()))
		cw, err := contentstandalonepg.NewWriter(tx)
		if err != nil {
			return empty, err
		}
		doc, err := cw.CreateReview(ctx, contentstandalonepg.CreateReviewInput{ID: contentID, TenantID: writer.tenantID, PrincipalID: c.ActorID, Title: c.Title, Status: "reviewing", CreatedAt: now, Blocks: managedContentBlocks(contentID, c.Blocks)})
		if err != nil {
			return empty, err
		}
		var series uuid.UUID
		if err = tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, writer.tenantID, c.InstanceID).Scan(&series); err != nil {
			return empty, err
		}
		relation, err := resource.NewDraft(resource.CreateDraftCommand{TenantID: writer.tenantID, SeriesID: series, InstanceID: c.InstanceID, Kind: resource.RelationKindInstanceReview, ContentID: doc.ID, ContentRevision: doc.UpdatedAt, AccessPolicy: resource.AccessPolicyPublic, ExpectedTargetVersion: c.ExpectedTargetVersion, CreatedBy: c.ActorID, IdempotencyKey: c.OperationID.String(), CreatedAt: now})
		if err != nil {
			return empty, err
		}
		if _, err = NewRepository(tx).CreateDraft(ctx, relation); err != nil {
			return empty, mapReviewResourceWriteError(err)
		}
		state.DraftRelationID = &relation.ID
	} else if c.Action == "publish" {
		if state.DraftRelationID == nil {
			return empty, resource.ErrReviewResourceConflict
		}
		state.ExpectedTargetVersion = c.ExpectedTargetVersion
		photoPlan, err := planManagedPhotoCuration(ctx, tx, writer.tenantID, c.InstanceID, state)
		if err != nil {
			return empty, err
		}
		if c.ExpectedPreviewToken != "" && c.ExpectedPreviewToken != photoPlan.token(c.InstanceID, state) {
			return empty, resource.ErrManagedReviewPreviewChanged
		}
		if err = writer.publishManagedDraft(ctx, tx, c, *state.DraftRelationID, now, digest); err != nil {
			return empty, err
		}
		if err = writer.applyManagedPhotoPlan(ctx, tx, c, *state.DraftRelationID, photoPlan, now); err != nil {
			return empty, err
		}
		state.PublishedRelationID = state.DraftRelationID
	} else {
		if state.PublishedRelationID == nil {
			return empty, resource.ErrReviewResourceConflict
		}
		state.PublishedRelationID = nil
	}
	state.Version++
	if _, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_review_state_versions(tenant_id,instance_id,version,draft_relation_id,published_relation_id,action,operation_id,request_digest,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, writer.tenantID, c.InstanceID, state.Version, state.DraftRelationID, state.PublishedRelationID, c.Action, c.OperationID, digest, c.ActorID, now); err != nil {
		return empty, err
	}
	if err = managedAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, c.InstanceID, c.RequestID, "review."+c.Action, state.Version); err != nil {
		return empty, err
	}
	state, err = hydrateManagedState(ctx, tx, writer.tenantID, c.InstanceID, state, false)
	if err != nil {
		return empty, err
	}
	return state, tx.Commit()
}
func (writer *ReviewResourceWriter) publishManagedDraft(ctx context.Context, tx *sql.Tx, c resource.ManagedReviewCommand, id uuid.UUID, now time.Time, digest string) error {
	repo := NewRepository(tx)
	relation, err := repo.GetByID(ctx, writer.tenantID, id)
	if err != nil {
		return err
	}
	if relation.InstanceID != c.InstanceID || relation.SessionID != nil || relation.ExpectedTargetVersion != c.ExpectedTargetVersion {
		return resource.ErrReviewResourceConflict
	}
	if _, err = repo.GetPublicationByRelation(ctx, writer.tenantID, id); err == nil {
		return nil
	} else if !errors.Is(err, ErrPublicationNotFound) {
		return err
	}
	snapshot, err := repo.GetContentSnapshotByRelation(ctx, writer.tenantID, id)
	if err != nil {
		return err
	}
	payload, _ := hex.DecodeString(digest)
	reason := reviewWriterReason
	if c.ReviewReason != "" {
		reason = c.ReviewReason
	}
	observation, err := resource.NewModerationObservation(resource.RecordModerationCommand{TenantID: writer.tenantID, RelationID: id, ContentID: relation.ContentID, ContentRevision: relation.ContentRevision, Provider: reviewWriterProvider, ProviderReference: "managed:" + c.OperationID.String(), PolicyVersion: writer.policyVersion, Source: resource.ModerationSourceManualReview, Decision: resource.ModerationDecisionApproved, SubjectDigest: snapshot.SubjectDigest[:], PayloadDigest: payload, ActorID: &c.ActorID, Reason: stringPointer(reason), ObservedAt: now, RecordedAt: now})
	if err != nil {
		return err
	}
	observed, err := repo.RecordModeration(ctx, observation)
	if err != nil {
		return err
	}
	publication, err := resource.NewPublication(resource.PublishCommand{TenantID: writer.tenantID, RelationID: id, ContentID: relation.ContentID, ContentRevision: relation.ContentRevision, ApprovalObservationID: observed.Observation.ID, AccessPolicy: resource.AccessPolicyPublic, ExpectedTargetVersion: relation.ExpectedTargetVersion, PublishedBy: c.ActorID, IdempotencyKey: c.OperationID.String(), PublishedAt: now})
	if err != nil {
		return err
	}
	_, err = repo.Publish(ctx, publication)
	return mapReviewResourceWriteError(err)
}

func managedContentBlocks(content uuid.UUID, blocks []resource.ReviewEditorBlock) []contentstandalonepg.ReviewBlockInput {
	result := []contentstandalonepg.ReviewBlockInput{}
	add := func(kind string, data map[string]string) {
		raw, _ := json.Marshal(data)
		result = append(result, contentstandalonepg.ReviewBlockInput{ID: uuid.NewSHA1(content, []byte(strconv.Itoa(len(result)))), Type: kind, SortOrder: len(result), Data: raw})
	}
	for index, b := range blocks {
		base := map[string]string{"managed_block": strconv.Itoa(index), "managed_kind": b.Type}
		switch b.Type {
		case "file":
			if b.File == nil {
				continue
			}
			base["file_id"] = b.File.FileID.String()
			base["label"] = b.Title
			base["media_kind"] = b.File.Kind
			base["sha256"] = b.File.SHA256
			kind := map[string]string{"photo": "image", "video": "video", "audio": "audio", "material": "file"}[b.File.Kind]
			add(kind, base)
		case "text", "title":
			base["text"] = b.Text
			add("text", base)
		case "image_group":
			for _, im := range b.Images {
				data := map[string]string{"managed_block": base["managed_block"], "managed_kind": b.Type, "url": im.URL, "label": im.Caption}
				add("image", data)
			}
		case "link":
			base["url"] = b.URL
			base["label"] = b.Title
			add("link", base)
		case "video":
			base["label"] = b.Title
			if b.VideoChannel != nil {
				base["kind"] = "video_channel_native"
				base["finder_user_name"] = b.VideoChannel.FinderUserName
				base["feed_id"] = b.VideoChannel.FeedID
				add("link", base)
			} else {
				base["url"] = b.URL
				add("video", base)
			}
		}
	}
	return result
}
func managedEditorBlocks(blocks []contentstandalonepg.ReviewBlock) []resource.ReviewEditorBlock {
	result := []resource.ReviewEditorBlock{}
	prior := ""
	for _, b := range blocks {
		var fields map[string]string
		if json.Unmarshal(b.Data, &fields) != nil {
			continue
		}
		key := fields["managed_block"]
		kind := fields["managed_kind"]
		if kind == "image_group" && key == prior && len(result) > 0 {
			result[len(result)-1].Images = append(result[len(result)-1].Images, resource.ReviewEditorImage{URL: fields["url"], Caption: fields["label"]})
			continue
		}
		item := resource.ReviewEditorBlock{Type: kind}
		switch kind {
		case "file":
			id, err := uuid.Parse(fields["file_id"])
			if err != nil {
				continue
			}
			item.Title = fields["label"]
			item.File = &resource.ReviewEditorFile{FileID: id, Kind: fields["media_kind"], SHA256: fields["sha256"], Reviewed: true}
		case "text", "title":
			item.Text = fields["text"]
		case "image_group":
			item.Images = []resource.ReviewEditorImage{{URL: fields["url"], Caption: fields["label"]}}
		case "link", "video":
			item.Title = fields["label"]
			item.URL = fields["url"]
			if fields["kind"] == "video_channel_native" {
				item.VideoChannel = &resource.ReviewVideoChannel{FinderUserName: fields["finder_user_name"], FeedID: fields["feed_id"]}
			}
		}
		result = append(result, item)
		prior = key
	}
	return result
}

func managedMediaCommand(c resource.ManagedReviewCommand) resource.CreateReviewResourceCommand {
	command := resource.CreateReviewResourceCommand{ActorID: c.ActorID, IdentityLinkID: c.IdentityLinkID, InstanceID: c.InstanceID, ExpectedTargetVersion: c.ExpectedTargetVersion}
	for _, b := range c.Blocks {
		if b.File != nil {
			command.Files = append(command.Files, resource.ReviewResourceFile{FileID: b.File.FileID, Kind: b.File.Kind, SHA256: b.File.SHA256, Reviewed: b.File.Reviewed})
		}
	}
	return command
}

var managedImageFilename = regexp.MustCompile(`[0-9a-f]{32}\.(?:jpg|png|webp)`)

func lockManagedImages(ctx context.Context, tx *sql.Tx, blocks []resource.ReviewEditorBlock) error {
	names := map[string]bool{}
	for _, b := range blocks {
		for _, im := range b.Images {
			for _, name := range managedImageFilename.FindAllString(im.URL, -1) {
				names[name] = true
			}
		}
	}
	ordered := []string{}
	for name := range names {
		ordered = append(ordered, name)
	}
	sort.Strings(ordered)
	for _, name := range ordered {
		if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, name); err != nil {
			return err
		}
		var deleted bool
		err := tx.QueryRowContext(ctx, `SELECT deleted_at IS NOT NULL FROM xiangwan_cover_gc_markers WHERE filename=$1`, name).Scan(&deleted)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if deleted {
			return resource.ErrReviewResourceConflict
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM xiangwan_cover_gc_markers WHERE filename=$1`, name); err != nil {
			return err
		}
	}
	return nil
}

// NewManagedRepository enables the additional managed-publication gate for the
// customer runtime. Existing approval, scope, governance and file checks stay.
func NewManagedRepository(db SQLDB) *Repository {
	repo := NewRepository(db)
	repo.managedReviews = true
	return repo
}
func (repository *Repository) managedPublicSQL(query string) string {
	if !repository.managedReviews {
		return query
	}
	predicate := "relation.id = publication.relation_id"
	query = strings.ReplaceAll(query, predicate, predicate+"\n AND (relation.relation_kind <> 'instance_review' OR xiangwan_review_relation_visible(relation.tenant_id,relation.instance_id,relation.id))")
	query = strings.ReplaceAll(query, "content_block.type AS block_type", "CASE WHEN content_block.type='text' AND content_block.data->>'managed_kind'='title' THEN 'heading' ELSE content_block.type END AS block_type")
	if strings.Contains(query, "activity_instance.completed_at <= $4") {
		query = strings.ReplaceAll(query, "AND activity_instance.completed_at <= $4", "AND activity_instance.completed_at <= $4\n AND "+activitypostgres.PublicReviewExistsSQL("activity_instance.tenant_id", "activity_instance.id"))
	}
	query = strings.ReplaceAll(query, "content_block.type IN ('link', 'image')", "content_block.type IN ('link', 'image', 'video')")
	return query
}

func mapManagedReviewError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && (pg.Code == "23505" || pg.Code == "40001" || pg.Code == "40P01") {
		return errors.Join(resource.ErrReviewResourceConflict, err)
	}
	return mapReviewResourceWriteError(err)
}
