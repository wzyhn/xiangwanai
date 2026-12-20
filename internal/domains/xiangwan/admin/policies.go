package xiangwanadmin

import (
	"context"
	"github.com/google/uuid"
	"time"
)

type PolicyPublication struct {
	Version     string    `json:"version"`
	Content     string    `json:"content"`
	Reason      string    `json:"reason"`
	PublishedAt time.Time `json:"published_at"`
}
type ManagedPolicy struct {
	EffectiveVersion string              `json:"effective_version"`
	EffectiveContent string              `json:"effective_content"`
	Kind             string              `json:"kind"`
	Version          int64               `json:"version"`
	DraftContent     string              `json:"draft_content"`
	PublishedVersion string              `json:"published_version"`
	PublishedContent string              `json:"published_content"`
	History          []PolicyPublication `json:"history"`
}
type ChangePolicyCommand struct {
	ActorID, IdentityLinkID, OperationID                    uuid.UUID
	RequestID, Action, Kind, Content, Reason, SourceVersion string
	ExpectedVersion                                         int64
}
type PolicyCatalog interface {
	ListPolicies(context.Context, Principal) ([]ManagedPolicy, error)
	ChangePolicy(context.Context, ChangePolicyCommand) (ManagedPolicy, error)
}
