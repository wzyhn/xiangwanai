package resourcepostgres

import (
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"time"
)

var reviewCandidatesSQL = `SELECT id,title,completed_at FROM xiangwan_activity_instances AS candidate_instance
WHERE tenant_id=$1 AND series_id=$2 AND id<>$3 AND status IN ('completed','archived')
AND completed_at IS NOT NULL AND completed_at<=now() AND ` + activitypostgres.PublicReviewExistsSQL("candidate_instance.tenant_id", "candidate_instance.id") + `
ORDER BY completed_at DESC,id DESC`

func (writer *ReviewResourceWriter) ListReviewCandidates(ctx context.Context, c resource.ReviewResourceListCommand, series uuid.UUID) ([]resource.ReviewCandidate, error) {
	if series == uuid.Nil {
		return nil, resource.ErrInvalidReviewResourceCommand
	}
	read := c
	if read.InstanceID == uuid.Nil {
		read.InstanceID = series
	}
	tx, err := writer.managedRead(ctx, read)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := readReviewCandidates(ctx, tx, writer.tenantID, series, c.InstanceID, writer.externalDomain)
	if err != nil {
		return nil, err
	}
	if err = managedAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, series, c.RequestID, "review.candidates_read", int64(len(result))); err != nil {
		return nil, err
	}
	return result, tx.Commit()
}
func readReviewCandidates(ctx context.Context, tx *sql.Tx, tenant, series, exclude uuid.UUID, policy resource.ExternalDomainPolicy) ([]resource.ReviewCandidate, error) {
	rows, err := tx.QueryContext(ctx, reviewCandidatesSQL, tenant, series, exclude)
	if err != nil {
		return nil, err
	}
	result := []resource.ReviewCandidate{}
	for rows.Next() {
		var c resource.ReviewCandidate
		var at time.Time
		if err = rows.Scan(&c.InstanceID, &c.Title, &at); err != nil {
			_ = rows.Close()
			return nil, err
		}
		c.CompletedAt = at.UTC().Format(time.RFC3339Nano)
		result = append(result, c)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return nil, err
	}

	visible := []resource.ReviewCandidate{}
	for _, candidate := range result {
		projected, err := readReviewCandidate(ctx, tx, tenant, series, candidate.InstanceID, policy)
		if err != nil {
			return nil, err
		}
		if projected.Available {
			visible = append(visible, projected)
		}
		if len(visible) == 3 {
			break
		}
	}
	result = visible

	return result, nil
}
func readReviewCandidate(ctx context.Context, tx *sql.Tx, tenant, series, id uuid.UUID, policy resource.ExternalDomainPolicy) (resource.ReviewCandidate, error) {
	c := resource.ReviewCandidate{InstanceID: id, Images: []string{}}
	var at sql.NullTime
	var available bool
	err := tx.QueryRowContext(ctx, `SELECT title,completed_at,`+activitypostgres.PublicReviewExistsSQL("candidate_instance.tenant_id", "candidate_instance.id")+` FROM xiangwan_activity_instances AS candidate_instance WHERE tenant_id=$1 AND series_id=$2 AND id=$3`, tenant, series, id).Scan(&c.Title, &at, &available)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if at.Valid {
		c.CompletedAt = at.Time.UTC().Format(time.RFC3339Nano)
	}
	if !available {
		return c, nil
	}
	review, err := NewManagedRepository(tx).ReadPublicReview(ctx, tenant, resource.PastHighlightReviewTarget{SeriesID: series, InstanceID: id}, policy)
	if err != nil {
		return c, err
	}
	c.Available = false
	seen := map[string]bool{}
	for _, doc := range review.Documents {
		for _, b := range doc.Blocks {
			if b.Availability == resource.PublicReviewBlockAvailable {
				c.Available = true
			}
			if b.Type != resource.PublicReviewBlockTypeImage || b.Availability != resource.PublicReviewBlockAvailable {
				continue
			}
			url := b.ExternalURL
			if url == "" && b.FileID != nil {
				url = "/api/v1/xiangwan/media/" + doc.RelationID.String() + "/" + b.BlockID.String() + "/" + b.FileID.String()
			}
			if url != "" && !seen[url] && len(c.Images) < 3 {
				seen[url] = true
				c.Images = append(c.Images, url)
			}
		}
	}
	return c, nil
}
func readReviewSelectionState(ctx context.Context, tx *sql.Tx, tenant, instance uuid.UUID) (resource.ReviewSelection, error) {
	state := resource.ReviewSelection{}
	var id uuid.NullUUID
	err := tx.QueryRowContext(ctx, `SELECT version,selected_instance_id FROM xiangwan_instance_review_selections WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1`, tenant, instance).Scan(&state.Version, &id)
	if errors.Is(err, sql.ErrNoRows) {
		return state, nil
	}
	if id.Valid {
		state.SelectedInstanceID = &id.UUID
	}
	return state, err
}
func (writer *ReviewResourceWriter) ReadReviewSelection(ctx context.Context, c resource.ReviewResourceListCommand) (resource.ReviewSelection, error) {
	tx, err := writer.managedRead(ctx, c)
	if err != nil {
		return resource.ReviewSelection{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var series uuid.UUID
	if err = tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, writer.tenantID, c.InstanceID).Scan(&series); err != nil {
		return resource.ReviewSelection{}, resource.ErrReviewResourceConflict
	}
	state, err := readReviewSelectionState(ctx, tx, writer.tenantID, c.InstanceID)
	if err != nil {
		return state, err
	}
	if state.SelectedInstanceID != nil {
		selected, err := readReviewCandidate(ctx, tx, writer.tenantID, series, *state.SelectedInstanceID, writer.externalDomain)
		if err != nil {
			return state, err
		}
		state.Selected = &selected
	}
	if err = managedAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, c.InstanceID, c.RequestID, "review.selection_read", state.Version); err != nil {
		return state, err
	}
	return state, tx.Commit()
}

// AppendManualReviewSelection is the transaction-bound seam used by Instance
// creation after the catalog has locked generation/identity/grant. It performs
// its own exact hierarchy, lifecycle, version and candidate revalidation.
func AppendManualReviewSelection(ctx context.Context, tx *sql.Tx, tenant, actor, operation, instance uuid.UUID, expected int64, selected *uuid.UUID, policy resource.ExternalDomainPolicy) (resource.ReviewSelection, error) {
	state := resource.ReviewSelection{}
	if tx == nil || tenant == uuid.Nil || actor == uuid.Nil || operation == uuid.Nil || instance == uuid.Nil || expected < 0 || selected != nil && (*selected == uuid.Nil || *selected == instance) {
		return state, resource.ErrInvalidReviewResourceCommand
	}
	digest := managedDigest(struct {
		Instance uuid.UUID
		Version  int64
		Selected *uuid.UUID
	}{instance, expected, selected})
	var priorInstance uuid.UUID
	var priorVersion int64
	var priorSelected uuid.NullUUID
	var priorDigest string
	err := tx.QueryRowContext(ctx, `SELECT instance_id,version,selected_instance_id,request_digest FROM xiangwan_instance_review_selections WHERE tenant_id=$1 AND created_by=$2 AND operation_id=$3`, tenant, actor, operation).Scan(&priorInstance, &priorVersion, &priorSelected, &priorDigest)
	if err == nil {
		if priorInstance != instance || priorDigest != digest {
			return state, resource.ErrReviewResourceConflict
		}
		state.Version = priorVersion
		if priorSelected.Valid {
			state.SelectedInstanceID = &priorSelected.UUID
		}
		return state, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	var series uuid.UUID
	var status string
	if err = tx.QueryRowContext(ctx, `SELECT series_id,status FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, tenant, instance).Scan(&series, &status); err != nil {
		return state, resource.ErrReviewResourceConflict
	}
	if status == "cancelled" || status == "archived" {
		return state, resource.ErrReviewResourceConflict
	}
	state, err = readReviewSelectionState(ctx, tx, tenant, instance)
	if err != nil {
		return state, err
	}
	if state.Version != expected {
		return state, resource.ErrReviewResourceConflict
	}
	if selected != nil {
		var eligible bool
		if err = tx.QueryRowContext(ctx, `SELECT `+activitypostgres.PublicReviewExistsSQL("candidate_instance.tenant_id", "candidate_instance.id")+` FROM xiangwan_activity_instances AS candidate_instance WHERE tenant_id=$1 AND id=$2 AND series_id=$3 FOR SHARE`, tenant, *selected, series).Scan(&eligible); err != nil || !eligible {
			return state, resource.ErrReviewResourceConflict
		}

		candidate, err := readReviewCandidate(ctx, tx, tenant, series, *selected, policy)
		if err != nil {
			return state, err
		}
		if !candidate.Available {
			return state, resource.ErrReviewResourceConflict
		}
		if state.SelectedInstanceID == nil || *state.SelectedInstanceID != *selected {
			list, err := readReviewCandidates(ctx, tx, tenant, series, instance, policy)
			if err != nil {
				return state, err
			}
			found := false
			for _, candidate := range list {
				if candidate.InstanceID == *selected {
					found = true
				}
			}
			if !found {
				return state, resource.ErrReviewResourceConflict
			}
		}

	}
	state.Version++
	state.SelectedInstanceID = selected
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_instance_review_selections(tenant_id,instance_id,version,selected_instance_id,operation_id,request_digest,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())`, tenant, instance, state.Version, selected, operation, digest, actor)
	return state, err
}
func (writer *ReviewResourceWriter) SaveReviewSelection(ctx context.Context, c resource.ReviewResourceListCommand, operation uuid.UUID, expected int64, selected *uuid.UUID) (result resource.ReviewSelection, resultErr error) {
	defer func() { resultErr = mapManagedReviewError(resultErr) }()
	if writer == nil || writer.db == nil || writer.authorize == nil || ctx == nil || c.ActorID == uuid.Nil || c.IdentityLinkID == uuid.Nil || c.InstanceID == uuid.Nil || operation == uuid.Nil || c.RequestID == "" {
		return result, resource.ErrInvalidReviewResourceCommand
	}
	tx, err := writer.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = lockReviewOperation(ctx, tx, writer.tenantID, resource.CreateReviewResourceCommand{ActorID: c.ActorID, OperationID: operation}); err != nil {
		return result, err
	}
	if err = writer.authorize(ctx, tx, c.ActorID, c.IdentityLinkID); err != nil {
		return result, err
	}
	result, err = AppendManualReviewSelection(ctx, tx, writer.tenantID, c.ActorID, operation, c.InstanceID, expected, selected, writer.externalDomain)
	if err != nil {
		return result, err
	}
	if err = managedAudit(ctx, tx, writer.tenantID, c.ActorID, c.IdentityLinkID, c.InstanceID, c.RequestID, "review.selection_save", result.Version); err != nil {
		return result, err
	}
	return result, tx.Commit()
}

type ManualPreviousReviewReader struct {
	repository *Repository
	policy     resource.ExternalDomainPolicy
}

func NewManualPreviousReviewReader(repository *Repository, policy resource.ExternalDomainPolicy) *ManualPreviousReviewReader {
	return &ManualPreviousReviewReader{repository: repository, policy: policy}
}
func (reader *ManualPreviousReviewReader) ReadPreviousInstanceReview(ctx context.Context, tenant, series, anchor uuid.UUID) (resource.PreviousReviewFacts, error) {
	facts := resource.PreviousReviewFacts{}
	if reader == nil || reader.repository == nil || ctx == nil || tenant == uuid.Nil || series == uuid.Nil || anchor == uuid.Nil {
		return facts, ErrInvalidPreviousReviewQuery
	}
	var selected uuid.UUID
	var title string
	var completed time.Time
	err := reader.repository.db.queryRowContext(ctx, `SELECT target.id,target.title,target.completed_at FROM xiangwan_instance_review_selections selection JOIN xiangwan_activity_instances current ON current.tenant_id=selection.tenant_id AND current.id=selection.instance_id JOIN xiangwan_activity_instances target ON target.tenant_id=current.tenant_id AND target.series_id=current.series_id AND target.id=selection.selected_instance_id WHERE selection.tenant_id=$1 AND selection.instance_id=$2 AND current.series_id=$3 AND selection.version=(SELECT max(version) FROM xiangwan_instance_review_selections WHERE tenant_id=$1 AND instance_id=$2) AND `+activitypostgres.PublicReviewExistsSQL("target.tenant_id", "target.id"), tenant, anchor, series).Scan(&selected, &title, &completed)
	if errors.Is(err, sql.ErrNoRows) {
		return facts, nil
	}
	if err != nil {
		return facts, err
	}
	review, err := reader.repository.ReadPublicReview(ctx, tenant, resource.PastHighlightReviewTarget{SeriesID: series, InstanceID: selected}, reader.policy)
	if err != nil {
		return facts, err
	}
	facts.Instance = &resource.PreviousInstanceFacts{InstanceID: selected, Title: title, CompletedAt: completed}
	for _, doc := range review.Documents {
		for _, b := range doc.Blocks {
			if b.Type == resource.PublicReviewBlockTypeImage && b.Availability == resource.PublicReviewBlockAvailable {
				image := resource.PreviousReviewImageFacts{RelationID: doc.RelationID, BlockID: b.BlockID, DocumentSortOrder: doc.SortOrder, BlockSortOrder: b.SortOrder, ExternalURL: b.ExternalURL}
				if b.FileID != nil {
					image.FileID = *b.FileID
				}
				facts.Images = append(facts.Images, image)
			}
		}
	}
	if len(facts.Images) == 0 {
		facts.Instance = nil
	}
	return facts, nil
}
