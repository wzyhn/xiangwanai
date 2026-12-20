package activitypostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"context"
	"github.com/google/uuid"
)

func ReadPublishedPolicies(ctx context.Context, db DBTX, tenant uuid.UUID) ([]activity.PublishedPolicy, error) {
	rows, err := db.QueryContext(ctx, `SELECT kind,published_version,published_content FROM xiangwan_policy_heads WHERE tenant_id=$1 AND published_version IS NOT NULL ORDER BY kind`, tenant)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []activity.PublishedPolicy{}
	for rows.Next() {
		var item activity.PublishedPolicy
		if err = rows.Scan(&item.Kind, &item.Version, &item.Content); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
