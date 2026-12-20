package xiangwanadmin

import (
	"context"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/google/uuid"
)

type ConsumerUser struct {
	ID              uuid.UUID                     `json:"id"`
	Nickname        string                        `json:"nickname"`
	AvatarURL       string                        `json:"avatar_url"`
	PhoneMasked     string                        `json:"phone_masked"`
	Occupation      string                        `json:"occupation"`
	Introduction    string                        `json:"introduction"`
	Tags            []string                      `json:"tags"`
	ActivitySummary *ConsumerUserActivityOverview `json:"activity_summary,omitempty"`
}

type ConsumerUserPage struct {
	Items    []ConsumerUser `json:"items"`
	Page     int            `json:"page"`
	PageSize int            `json:"page_size"`
	Total    int64          `json:"total"`
}

type ConsumerUserActivityOverview struct {
	ConfirmedRegistrations int64                      `json:"confirmed_registrations"`
	LatestAttendedActivity string                     `json:"latest_attended_activity,omitempty"`
	Roles                  []ConsumerUserOverviewRole `json:"roles"`
	AdditionalRoleCount    int64                      `json:"additional_role_count"`
}

type ConsumerUserOverviewRole struct {
	Label   string `json:"label"`
	Current bool   `json:"current"`
}

// ConsumerUserOverviewCatalog enriches only an explicitly requested search page.
type ConsumerUserOverviewCatalog interface {
	SearchConsumerUserOverview(context.Context, Principal, string, int, int) (ConsumerUserPage, error)
}

type UserActivity struct {
	ID         string     `json:"id"`
	InstanceID uuid.UUID  `json:"instance_id"`
	SessionID  *uuid.UUID `json:"session_id,omitempty"`
	Title      string     `json:"title"`
	Kind       string     `json:"kind"`
	Status     string     `json:"status"`
	Role       string     `json:"role,omitempty"`
	RoleName   string     `json:"role_name,omitempty"`
	OccurredAt time.Time  `json:"occurred_at"`
}

type UserActivityPage struct {
	User     ConsumerUser        `json:"user"`
	Items    []UserActivity      `json:"items"`
	Page     int                 `json:"page"`
	PageSize int                 `json:"page_size"`
	Total    int64               `json:"total"`
	Summary  UserActivitySummary `json:"summary"`
}

// Counts cover the user's complete tenant history, independently of page filters.
// Display identities do not confer financial or People entitlements.
type UserActivitySummary struct {
	ConfirmedRegistrations int64                   `json:"confirmed_registrations"`
	AttendedSessions       int64                   `json:"attended_sessions"`
	CurrentRoles           []UserActivityRoleCount `json:"current_roles"`
}

type UserActivityRoleCount struct {
	Role  string `json:"role"`
	Count int64  `json:"count"`
}

type UserActivityFilter struct {
	Kind   string
	Status string
	Role   string
}

func ValidUserActivityFilter(filter UserActivityFilter) bool {
	if filter.Kind != "" && filter.Kind != "registration" && filter.Kind != "identity" {
		return false
	}
	switch filter.Status {
	case "", "confirmed", "pending_payment", "cancelled", "active", "revoked":
	default:
		return false
	}
	if filter.Role != "" && !people.ValidPresentationRole(filter.Role) {
		return false
	}
	if filter.Kind == "registration" && (filter.Role != "" || filter.Status == "active" || filter.Status == "revoked") {
		return false
	}
	if filter.Kind == "identity" && (filter.Status == "confirmed" || filter.Status == "pending_payment" || filter.Status == "cancelled") {
		return false
	}
	return true
}

type ConsumerUserActivityCatalog interface {
	ListConsumerUserActivities(context.Context, Principal, uuid.UUID, UserActivityFilter, int, int) (UserActivityPage, error)
}

type InstanceLeader struct {
	people.LeaderAssignment
	Nickname  string `json:"nickname"`
	AvatarURL string `json:"avatar_url"`
	Available bool   `json:"available"`
}

type InstanceLeaders struct {
	Version int64            `json:"version"`
	Items   []InstanceLeader `json:"items"`
}

type SaveInstanceLeadersCommand struct {
	ActorID         uuid.UUID
	IdentityLinkID  uuid.UUID
	OperationID     uuid.UUID
	RequestID       string
	InstanceID      uuid.UUID
	ExpectedVersion int64
	Items           []people.LeaderAssignment
}

type InstanceLeaderCatalog interface {
	SearchConsumerUsers(context.Context, Principal, string, int, int) (ConsumerUserPage, error)
	GetConsumerUserActivities(context.Context, Principal, uuid.UUID, int, int) (UserActivityPage, error)
	GetInstanceLeaders(context.Context, Principal, uuid.UUID) (InstanceLeaders, error)
	SaveInstanceLeaders(context.Context, SaveInstanceLeadersCommand) (InstanceLeaders, error)
}
