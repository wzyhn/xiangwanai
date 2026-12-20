package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/google/uuid"
)

// Read the optional Series configuration in the administrator's existing
// authorized snapshot without widening consumer repository projections.
func fillSeriesActivityTypes(ctx context.Context, db activitypostgres.DBTX, tenantID uuid.UUID, series []*activity.Series) error {
	if len(series) == 0 {
		return nil
	}
	ids := make([]string, len(series))
	targets := make(map[uuid.UUID]*activity.Series, len(series))
	for index, value := range series {
		ids[index] = value.ID.String()
		targets[value.ID] = value
	}
	rows, err := db.QueryContext(ctx, `
SELECT series.id, series.activity_type,
       series.activity_type IS NOT NULL AND EXISTS (
           SELECT 1 FROM xiangwan_activity_instances AS instance
           WHERE instance.tenant_id = series.tenant_id AND instance.series_id = series.id
       )
FROM xiangwan_activity_series AS series
WHERE series.tenant_id = $1 AND series.id = ANY($2::UUID[])
`, tenantID, "{"+strings.Join(ids, ",")+"}")
	if err != nil {
		return fmt.Errorf("read Series activity types: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var kind sql.NullString
		var locked bool
		if err := rows.Scan(&id, &kind, &locked); err != nil {
			return err
		}
		if value := targets[id]; value != nil {
			value.ActivityTypeLocked = locked
			if kind.Valid {
				activityType := activity.ActivityType(kind.String)
				value.ActivityType = &activityType
			}
		}
	}
	return rows.Err()
}
