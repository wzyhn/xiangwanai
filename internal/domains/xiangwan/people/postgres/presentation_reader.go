package peoplepostgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/google/uuid"
)

// PresentationReader reads only the latest explicit display assignments. It
// does not fall back to benefit roles or publish private consumer extensions.
type PresentationReader struct{ repository *Repository }

func NewPresentationReader(db DBTX) *PresentationReader {
	return &PresentationReader{repository: NewRepository(db)}
}

func (reader *PresentationReader) ListInstanceSessionLeaders(ctx context.Context, tenantID, instanceID uuid.UUID) ([]people.SessionLeaderFacts, error) {
	if reader == nil || reader.repository == nil || reader.repository.db == nil || tenantID == uuid.Nil || instanceID == uuid.Nil {
		return nil, ErrInvalidLeaderQuery
	}
	rows, err := reader.repository.db.queryContext(ctx, `
WITH current_leaders AS (
 SELECT items,created_at FROM xiangwan_instance_leader_versions
 WHERE tenant_id=$1 AND instance_id=$2 ORDER BY version DESC LIMIT 1
)
SELECT p.id,a.item->>'role',COALESCE(a.item->>'role_name',''),COALESCE(NULLIF(p.nickname,''),'微信用户'),COALESCE(p.avatar_url,''),
 a.item->>'description',a.item->'tags',a.position,current_leaders.created_at
FROM current_leaders CROSS JOIN LATERAL jsonb_array_elements(items) WITH ORDINALITY a(item,position)
JOIN principals p ON p.id=(a.item->>'user_id')::uuid AND p.status='active' AND p.deleted_at IS NULL
WHERE EXISTS(SELECT 1 FROM xiangwan_registration_contact_defaults d WHERE d.tenant_id=$1 AND d.principal_id=p.id)
 OR EXISTS(SELECT 1 FROM xiangwan_consumer_profile_candidates c WHERE c.tenant_id=$1 AND c.principal_id=p.id)
 OR EXISTS(SELECT 1 FROM xiangwan_registrations r WHERE r.tenant_id=$1 AND r.principal_id=p.id)
ORDER BY a.position LIMIT 8
`, tenantID, instanceID)
	if err != nil {
		return nil, fmt.Errorf("read Instance leader presentation: %w", err)
	}
	defer func() { _ = rows.Close() }()
	result := []people.SessionLeaderFacts{}
	for rows.Next() {
		var item people.SessionLeaderFacts
		var tags []byte
		if err := rows.Scan(&item.BindingID, &item.PresentationRole, &item.PresentationRoleName, &item.DisplayName, &item.AvatarURL, &item.Description, &tags, &item.DisplayOrder, &item.GrantedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(tags, &item.Tags); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}
