package activitypostgres

import (
	"context"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"github.com/google/uuid"
)

// Defaults are virtual until edited/deleted, so newly provisioned tenants
// have the same initial catalogue without a read performing a write.
func (repository *Repository) ListActivityTypes(ctx context.Context, tenantID uuid.UUID) ([]activity.ActivityTypeDefinition, error) {
	rows, err := repository.db.queryContext(ctx, `
WITH defaults(code, name, position) AS (VALUES
 ('ai_roundtable','AI 圆桌派',1), ('special_event','专题活动',2),
 ('course','课程',3), ('competition','赛事',4), ('custom','自定义活动',5)
), catalogue AS (
 SELECT defaults.code, COALESCE(stored.name,defaults.name) AS name,
        COALESCE(stored.version,1) AS version, defaults.position
 FROM defaults LEFT JOIN xiangwan_activity_types AS stored
 ON stored.tenant_id=$1 AND stored.code=defaults.code
 WHERE stored.deleted_at IS NULL
 UNION ALL
 SELECT code,name,version,100 FROM xiangwan_activity_types
 WHERE tenant_id=$1 AND deleted_at IS NULL AND code NOT IN (SELECT code FROM defaults)
)
SELECT code,name,version FROM catalogue ORDER BY position,name,code`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []activity.ActivityTypeDefinition{}
	for rows.Next() {
		var item activity.ActivityTypeDefinition
		if err := rows.Scan(&item.Code, &item.Name, &item.Version); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}
