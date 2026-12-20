package activitypostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"context"
	"github.com/google/uuid"
)

func (r *Repository) EnableRegistrationSettings() { r.registrationSettings = true }
func (r *Repository) ReadRegistrationSettings(ctx context.Context, tenantID, instanceID uuid.UUID) (activity.RegistrationSettings, error) {
	var raw []byte
	if err := r.db.queryRowContext(ctx, `SELECT registration_settings FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, tenantID, instanceID).Scan(&raw); err != nil {
		return activity.RegistrationSettings{}, err
	}
	return activity.DecodeRegistrationSettings(raw)
}
