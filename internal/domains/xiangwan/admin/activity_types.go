package xiangwanadmin

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"context"
	"github.com/google/uuid"
)

type ManagedActivityType struct {
	activity.ActivityTypeDefinition
	SeriesCount    int64 `json:"series_count"`
	ReferenceCount int64 `json:"reference_count"`
}

type ActivityTypeCatalog interface {
	ListActivityTypes(context.Context, Principal) ([]ManagedActivityType, error)
	ChangeActivityType(context.Context, ChangeActivityTypeCommand) (ManagedActivityType, error)
}

type ChangeActivityTypeCommand struct {
	ActorID         uuid.UUID
	IdentityLinkID  uuid.UUID
	OperationID     uuid.UUID
	RequestID       string
	Action          string
	Code            activity.ActivityType
	Name            string
	ExpectedVersion int64
}
