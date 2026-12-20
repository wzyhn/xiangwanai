package postgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"database/sql"
	"encoding/json"
	"github.com/google/uuid"
)

func (c *Catalog) EnableRegistrationSettings() { c.registrationSettings = true }

// Caller holds the Instance lock and the existing live Grant/generation and
// presentation-revision fences. Preserve the old body before a conversion.
func (c *Catalog) writeRegistrationSettings(ctx context.Context, tx *sql.Tx, id, actor uuid.UUID, in activity.RegistrationSettings) (activity.RegistrationSettings, bool, error) {
	var raw, previousBody []byte
	if err := tx.QueryRowContext(ctx, `SELECT registration_settings,detail_blocks FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, c.tenantID, id).Scan(&raw, &previousBody); err != nil {
		return in, false, err
	}
	old, err := activity.DecodeRegistrationSettings(raw)
	if err != nil {
		return in, false, err
	}
	in, err = activity.NormalizeRegistrationSettings(in)
	if err != nil {
		return in, false, admin.ErrInvalidCatalogRequest
	}
	in.NoticeVersion = old.NoticeVersion
	if old.NoticeVersion == 0 || old.NoticeText != in.NoticeText {
		in.NoticeVersion++
		if _, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_registration_notice_versions(tenant_id,instance_id,version,notice_text,previous_detail_blocks,actor_id,created_at) VALUES($1,$2,$3,$4,$5::JSONB,$6,$7)`, c.tenantID, id, in.NoticeVersion, in.EffectiveNoticeText(), string(previousBody), actor, c.now().UTC()); err != nil {
			return in, false, err
		}
	}
	encoded, err := json.Marshal(in)
	if err != nil {
		return in, false, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_instances SET registration_settings=$3::JSONB WHERE tenant_id=$1 AND id=$2`, c.tenantID, id, string(encoded)); err != nil {
		return in, false, err
	}
	return in, old != in, nil
}
