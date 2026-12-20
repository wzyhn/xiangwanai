package xiangwanadmin

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"time"
)

var ErrDraftHasReferences = errors.New("xiangwan draft has publication or business references")

type DeleteDraftCommand struct {
	ActorID, IdentityLinkID, OperationID, InstanceID uuid.UUID
	RequestID, Reason                                string
	ExpectedVersion                                  int64
}
type DraftDeletion struct {
	InstanceID uuid.UUID `json:"instance_id"`
	Version    int64     `json:"version"`
	DeletedAt  time.Time `json:"deleted_at"`
}
type DraftDeletionCatalog interface {
	DeleteDraft(context.Context, DeleteDraftCommand) (DraftDeletion, error)
}
