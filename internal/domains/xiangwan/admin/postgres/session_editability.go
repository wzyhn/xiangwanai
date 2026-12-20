package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"github.com/google/uuid"
)

// Count historical references for each Session separately. Instance-wide
// resources use a nil UUID because their scope includes every Session.
func instanceOperationalReferences(ctx context.Context, tx *sql.Tx, tenantID, instanceID uuid.UUID) (map[uuid.UUID]int64, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT session_id, count(*)
FROM (
    SELECT session_id FROM xiangwan_registrations WHERE tenant_id = $1 AND instance_id = $2
    UNION ALL
    SELECT session_id FROM xiangwan_orders WHERE tenant_id = $1 AND instance_id = $2
    UNION ALL
    SELECT session_id FROM xiangwan_resource_relations WHERE tenant_id = $1 AND instance_id = $2
) AS refs
GROUP BY session_id
`, tenantID, instanceID)
	if err != nil {
		return nil, fmt.Errorf("read Session operational references: %w", err)
	}
	defer func() { _ = rows.Close() }()

	counts := make(map[uuid.UUID]int64)
	for rows.Next() {
		var sessionID uuid.NullUUID
		var count int64
		if err := rows.Scan(&sessionID, &count); err != nil {
			return nil, fmt.Errorf("scan Session operational references: %w", err)
		}
		counts[sessionID.UUID] = count
	}
	return counts, rows.Err()
}

func setOperationalEditability(s *activity.Session, instanceStatus activity.InstanceStatus, refs int64, now time.Time) {
	s.OperationalReferenceCount = refs
	s.OperationalEditReason = operationalEditReason(*s, instanceStatus, refs, now)
	s.OperationalEditable = s.OperationalEditReason == ""
}

func operationalEditReason(session activity.Session, instanceStatus activity.InstanceStatus, refs int64, now time.Time) string {
	switch instanceStatus {
	case activity.InstanceStatusDraft:
		if session.Status == activity.SessionStatusDraft {
			return ""
		}
	case activity.InstanceStatusPendingPublish:
		return "活动已安排定时发布。请在「发布与场次」取消定时发布后，再修改时间、价格或地点。"
	case activity.InstanceStatusPublished:
		if session.Status != activity.SessionStatusPublished {
			break
		}
		if session.SessionStartAt == nil || !session.SessionStartAt.After(now) {
			return "当前场次已开始，时间、价格和地点保留为历史记录。"
		}
		if refs > 0 || session.ConfirmedRegistrationCount > 0 || session.ActiveHoldCount > 0 {
			return "当前场次已有报名、订单或相关资料，含已取消的历史记录；时间、价格和地点暂不可直接更正。"
		}
		return ""
	}
	return "当前场次已结束、取消或归档，时间、价格和地点保留为历史记录。"
}
