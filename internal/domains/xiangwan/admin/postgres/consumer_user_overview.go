package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/google/uuid"
)

const consumerUserOverviewRoleLimit = 4

// Determine the latest version before filtering by user. An empty replacement
// roster ends the previous assignments even though it contains no matching row.
const consumerUserOverviewSQL = `
WITH page_users AS MATERIALIZED (
    SELECT unnest($2::uuid[]) AS principal_id
), confirmed_registrations AS (
    SELECT r.principal_id, count(*) AS total
    FROM xiangwan_registrations r
    JOIN page_users p ON p.principal_id = r.principal_id
    WHERE r.tenant_id = $1 AND r.participation_status = 'confirmed'
    GROUP BY r.principal_id
), roster_versions AS (
    SELECT instance_id, version, created_at, items,
           max(version) OVER (PARTITION BY instance_id) AS latest_version
    FROM xiangwan_instance_leader_versions
    WHERE tenant_id = $1
), roster_roles AS (
    SELECT p.principal_id, item.value->>'role' AS role_code,
           COALESCE(item.value->>'role_name', '') AS role_name,
           v.version = v.latest_version AS is_current,
           v.created_at, v.instance_id, v.version
    FROM roster_versions v
    CROSS JOIN LATERAL jsonb_array_elements(v.items) AS item(value)
    JOIN page_users p ON p.principal_id::text = item.value->>'user_id'
), distinct_roles AS (
    SELECT DISTINCT ON (principal_id, role_code) principal_id, role_code, role_name, is_current
    FROM roster_roles
    ORDER BY principal_id, role_code, is_current DESC, created_at DESC, instance_id, version DESC
), ranked_roles AS (
    SELECT *, row_number() OVER (PARTITION BY principal_id ORDER BY is_current DESC, role_code) AS rank
    FROM distinct_roles
), role_pages AS (
    SELECT principal_id, count(*) AS total,
           jsonb_agg(jsonb_build_object('code', role_code, 'name', role_name, 'current', is_current)
               ORDER BY rank) FILTER (WHERE rank <= $3) AS roles
    FROM ranked_roles
    GROUP BY principal_id
)
SELECT p.principal_id, COALESCE(r.total, 0), COALESCE(recent.title, ''),
       COALESCE(roles.roles, '[]'::jsonb), COALESCE(roles.total, 0)
FROM page_users p
LEFT JOIN confirmed_registrations r ON r.principal_id = p.principal_id
LEFT JOIN role_pages roles ON roles.principal_id = p.principal_id
LEFT JOIN LATERAL (
    SELECT i.title
    FROM xiangwan_checkins c
    JOIN xiangwan_activity_instances i ON i.tenant_id = c.tenant_id AND i.id = c.instance_id
    WHERE c.tenant_id = $1 AND c.principal_id = p.principal_id AND c.checkin_status = 'checked_in'
    ORDER BY c.checked_in_at DESC, c.id DESC
    LIMIT 1
) recent ON true`

// Enrich only the already selected search page under its live grant lock.
func fillConsumerUserActivityOverviews(ctx context.Context, tx *sql.Tx, tenant uuid.UUID, items []admin.ConsumerUser) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(items))
	byID := make(map[uuid.UUID]int, len(items))
	for i, user := range items {
		ids[i] = user.ID
		byID[user.ID] = i
	}
	rows, err := tx.QueryContext(ctx, consumerUserOverviewSQL, tenant, ids, consumerUserOverviewRoleLimit)
	if err != nil {
		return fmt.Errorf("read consumer user overviews: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id uuid.UUID
		var rolesJSON []byte
		var totalRoles int64
		var overview admin.ConsumerUserActivityOverview
		if err := rows.Scan(&id, &overview.ConfirmedRegistrations, &overview.LatestAttendedActivity, &rolesJSON, &totalRoles); err != nil {
			return fmt.Errorf("scan consumer user overview: %w", err)
		}
		index, ok := byID[id]
		if !ok {
			return fmt.Errorf("consumer user overview target outside search page")
		}
		var roles []struct {
			Code    string `json:"code"`
			Name    string `json:"name"`
			Current bool   `json:"current"`
		}
		if err := json.Unmarshal(rolesJSON, &roles); err != nil {
			return fmt.Errorf("decode consumer user overview roles: %w", err)
		}
		overview.Roles = make([]admin.ConsumerUserOverviewRole, 0, len(roles))
		for _, role := range roles {
			label := people.PresentationAssignmentLabel(role.Code, role.Name)
			if label == "" {
				return fmt.Errorf("consumer user overview has an invalid presentation role label")
			}
			overview.Roles = append(overview.Roles, admin.ConsumerUserOverviewRole{Label: label, Current: role.Current})
		}
		overview.AdditionalRoleCount = totalRoles - int64(len(roles))
		items[index].ActivitySummary = &overview
	}
	return rows.Err()
}
