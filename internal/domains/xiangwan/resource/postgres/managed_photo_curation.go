package resourcepostgres

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/google/uuid"
)

type managedReviewPhoto struct {
	id      uuid.UUID
	asset   string
	caption string
}

type managedPhotoPlan struct {
	Source   uuid.UUID
	Revision int64
	Ordered  []uuid.UUID
	Cover    *uuid.UUID
}

func (plan managedPhotoPlan) token(instance uuid.UUID, state resource.ManagedReviewState) string {
	return managedDigest(struct {
		Instance, Draft uuid.UUID
		Version, Target int64
		Photos          managedPhotoPlan
	}{instance, *state.DraftRelationID, state.Version, state.ExpectedTargetVersion, plan})
}

// Preview reads one repeatable snapshot. Publish computes the same plan under
// the Instance write lock, after resolving any replay of an earlier operation.
func planManagedPhotoCuration(ctx context.Context, tx *sql.Tx, tenant, instance uuid.UUID, state resource.ManagedReviewState) (managedPhotoPlan, error) {
	var plan managedPhotoPlan
	previous, destination := state.PublishedRelationID, *state.DraftRelationID
	if previous == nil {
		var lastPublished uuid.UUID
		err := tx.QueryRowContext(ctx, `
SELECT published_relation_id FROM xiangwan_review_state_versions
WHERE tenant_id=$1 AND instance_id=$2 AND action='publish' AND published_relation_id IS NOT NULL
ORDER BY version DESC LIMIT 1`, tenant, instance).Scan(&lastPublished)
		if errors.Is(err, sql.ErrNoRows) {
			return plan, nil
		}
		if err != nil {
			return plan, err
		}
		previous = &lastPublished
	}
	plan.Source = *previous
	curation, err := latestPhotoCuration(ctx, tx, tenant, *previous)
	if errors.Is(err, sql.ErrNoRows) {
		return plan, nil
	}
	if errors.Is(err, resource.ErrPhotoCurationConflict) {
		return plan, errors.Join(resource.ErrReviewResourceConflict, err)
	}
	if err != nil {
		return plan, err
	}
	plan.Revision = curation.Version
	before, err := managedReviewPhotos(ctx, tx, tenant, instance, *previous, true)
	if err != nil {
		return plan, err
	}
	if len(before) == 0 {
		return plan, resource.ErrReviewResourceConflict
	}
	known := make(map[uuid.UUID]bool, len(before))
	for _, photo := range before {
		known[photo.id] = true
	}
	for _, id := range curation.OrderedBlockIDs {
		if !known[id] {
			return plan, resource.ErrReviewResourceConflict
		}
	}
	if *previous == destination {
		plan.Ordered, plan.Cover = curation.OrderedBlockIDs, curation.CoverBlockID
		return plan, nil
	}
	after, err := managedReviewPhotos(ctx, tx, tenant, instance, destination, false)
	if err != nil {
		return plan, err
	}
	ordered, cover := inheritPhotoOrder(curation, before, after)
	defaultOrder := make([]uuid.UUID, 0, len(after))
	for _, photo := range after {
		defaultOrder = append(defaultOrder, photo.id)
	}
	if cover == nil && equalPhotoIDs(ordered, defaultOrder) {
		return plan, nil
	}
	plan.Ordered, plan.Cover = ordered, cover
	return plan, nil
}

func (writer *ReviewResourceWriter) applyManagedPhotoPlan(ctx context.Context, tx *sql.Tx, command resource.ManagedReviewCommand, destination uuid.UUID, plan managedPhotoPlan, now time.Time) error {
	if plan.Source == destination || plan.Ordered == nil {
		return nil
	}
	encoded, err := encodePhotoIDs(plan.Ordered)
	if err != nil {
		return errors.Join(resource.ErrReviewResourceConflict, err)
	}
	operation := resource.PhotoCurationWriteCommand{
		PhotoCurationReadCommand: resource.PhotoCurationReadCommand{ActorID: command.ActorID, RelationID: destination},
		OperationID:              uuid.NewSHA1(command.OperationID, []byte("xiangwan/review-photo-inheritance/"+destination.String())),
		CoverSpecified:           true,
	}
	return insertPhotoCuration(ctx, tx, writer.tenantID, operation, encoded, plan.Cover, now)
}

// Both relations use pinned content from the same Instance. The source must
// have a publication; the destination can be a saved draft.
func managedReviewPhotos(ctx context.Context, tx *sql.Tx, tenant, instance, relation uuid.UUID, publishedOnly bool) ([]managedReviewPhoto, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT block.id, COALESCE(block.data->>'url', ''), COALESCE(block.data->>'file_id', ''),
       COALESCE(block.data->>'label', block.data->>'caption', '')
FROM xiangwan_resource_relations AS relation
JOIN contents AS content ON content.tenant_id=relation.tenant_id AND content.id=relation.content_id
 AND content.principal_id=relation.created_by AND content.type='review'
 AND COALESCE(content.metadata->>'product_code','') IN ('','wq-xiangwan') AND content.visibility='private'
 AND content.status IN ('active','reviewing') AND content.deleted_at IS NULL
 AND content.updated_at=relation.content_revision_at
JOIN blocks AS block ON block.content_id=content.id AND block.type='image'
WHERE relation.tenant_id=$1 AND relation.instance_id=$2 AND relation.id=$3
  AND relation.relation_kind='instance_review' AND relation.session_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM content_governance AS governance WHERE governance.content_id=content.id)
  AND (NOT $4::boolean OR EXISTS (
      SELECT 1 FROM xiangwan_resource_publications AS publication
      WHERE publication.tenant_id=relation.tenant_id AND publication.relation_id=relation.id
        AND publication.content_id=relation.content_id AND publication.content_revision_at=relation.content_revision_at
  ))
ORDER BY block.sort_order, block.id LIMIT 31`, tenant, instance, relation, publishedOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var photos []managedReviewPhoto
	for rows.Next() {
		var photo managedReviewPhoto
		var rawURL, rawFile string
		if err := rows.Scan(&photo.id, &rawURL, &rawFile, &photo.caption); err != nil {
			return nil, err
		}
		if rawFile != "" {
			fileID, err := uuid.Parse(rawFile)
			if err != nil || fileID == uuid.Nil {
				return nil, resource.ErrReviewResourceConflict
			}
			photo.asset = "file:" + fileID.String()
		} else if rawURL != "" {
			photo.asset = "url:" + rawURL
		} else {
			return nil, resource.ErrReviewResourceConflict
		}
		photos = append(photos, photo)
	}
	if len(photos) > 30 {
		return nil, resource.ErrReviewResourceConflict
	}
	return photos, rows.Err()
}

func inheritPhotoOrder(curation resource.PhotoCurationReceipt, before, after []managedReviewPhoto) ([]uuid.UUID, *uuid.UUID) {
	visible := make(map[uuid.UUID]bool, len(curation.OrderedBlockIDs))
	for _, id := range curation.OrderedBlockIDs {
		visible[id] = true
	}
	matches := make(map[uuid.UUID]uuid.UUID, len(before))
	matched := make(map[uuid.UUID]bool, len(after))
	// Match the caption first for repeated references to the same asset. When
	// indistinguishable copies are removed, prefer retaining a hidden copy.
	type key struct{ asset, caption string }
	pair := func(exactCaption bool) {
		keyOf := func(photo managedReviewPhoto) key {
			if exactCaption {
				return key{photo.asset, photo.caption}
			}
			return key{asset: photo.asset}
		}
		sources, destinations := make(map[key][]uuid.UUID), make(map[key][]uuid.UUID)
		for _, photo := range before {
			if _, ok := matches[photo.id]; !ok {
				k := keyOf(photo)
				sources[k] = append(sources[k], photo.id)
			}
		}
		for _, photo := range after {
			if !matched[photo.id] {
				k := keyOf(photo)
				destinations[k] = append(destinations[k], photo.id)
			}
		}
		for k, next := range destinations {
			old := sources[k]
			if len(old) > len(next) {
				sort.SliceStable(old, func(i, j int) bool { return !visible[old[i]] && visible[old[j]] })
			}
			for i := 0; i < min(len(old), len(next)); i++ {
				matches[old[i]], matched[next[i]] = next[i], true
			}
		}
	}
	pair(true)
	pair(false)
	ordered := make([]uuid.UUID, 0, len(after))
	for _, id := range curation.OrderedBlockIDs {
		if match, ok := matches[id]; ok {
			ordered = append(ordered, match)
		}
	}
	for _, photo := range after {
		if !matched[photo.id] {
			ordered = append(ordered, photo.id)
		}
	}
	if curation.CoverBlockID != nil {
		if cover, ok := matches[*curation.CoverBlockID]; ok {
			return ordered, &cover
		}
	}
	return ordered, nil
}
