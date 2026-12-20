package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
)

// Batch the latest immutable workflow states inside the authorized list read.
// A missing state means no managed material; no body or URL is read here.
func fillInstanceReviewSummaries(ctx context.Context, tx *sql.Tx, tenant uuid.UUID, items []xiangwanadmin.InstanceListItem) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(items))
	byID := make(map[uuid.UUID]int, len(items))
	for i := range items {
		ids[i] = items[i].Instance.ID
		byID[ids[i]] = i
		items[i].Review = &xiangwanadmin.InstanceReviewSummary{Status: "not_started"}
	}
	rows, err := tx.QueryContext(ctx, `
SELECT DISTINCT ON (instance_id) instance_id, draft_relation_id, published_relation_id, created_at
FROM xiangwan_review_state_versions
WHERE tenant_id=$1 AND instance_id=ANY($2::uuid[])
ORDER BY instance_id,version DESC`, tenant, ids)
	if err != nil {
		return fmt.Errorf("read admin review summaries: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id uuid.UUID
		var draft, published uuid.NullUUID
		var at time.Time
		if err := rows.Scan(&id, &draft, &published, &at); err != nil {
			return fmt.Errorf("scan admin review summary: %w", err)
		}
		index, ok := byID[id]
		if !ok {
			return fmt.Errorf("unexpected admin review target")
		}
		status := "not_started"
		switch {
		case published.Valid && draft.Valid && draft.UUID != published.UUID:
			status = "unpublished_changes"
		case published.Valid:
			status = "published"
		case draft.Valid:
			status = "draft"
		}
		items[index].Review = &xiangwanadmin.InstanceReviewSummary{Status: status, UpdatedAt: &at}
	}
	return rows.Err()
}
