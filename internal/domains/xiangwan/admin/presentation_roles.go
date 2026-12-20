package xiangwanadmin

import (
	"context"
	"github.com/google/uuid"
)

// Presentation roles never change authorization or benefit eligibility.
type PresentationRole struct {
	Code           string `json:"code"`
	Name           string `json:"name"`
	Active         bool   `json:"active"`
	Version        int64  `json:"version"`
	ReferenceCount int64  `json:"reference_count"`
}
type ChangePresentationRoleCommand struct {
	ActorID, IdentityLinkID, OperationID uuid.UUID
	RequestID, Action, Code, Name        string
	Active                               bool
	ExpectedVersion                      int64
}
type PresentationRoleCatalog interface {
	ListPresentationRoles(context.Context, Principal) ([]PresentationRole, error)
	ChangePresentationRole(context.Context, ChangePresentationRoleCommand) (PresentationRole, error)
}
