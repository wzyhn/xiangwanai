package resource

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// ErrWorkVersionConflict means the write found no matching receipt and its version or state has changed.
var ErrWorkVersionConflict = fmt.Errorf("%w: work version changed", ErrReviewResourceConflict)

type Work struct {
	Status                string              `json:"status"`
	ID                    uuid.UUID           `json:"id"`
	Version               int64               `json:"version"`
	InstanceID            uuid.UUID           `json:"instance_id"`
	InstanceTitle         string              `json:"instance_title"`
	ExpectedTargetVersion int64               `json:"expected_target_version"`
	AuthorID              uuid.UUID           `json:"author_id"`
	AuthorName            string              `json:"author_name"`
	AuthorAvatar          string              `json:"author_avatar"`
	Kind                  string              `json:"kind"`
	CoverImageURL         string              `json:"cover_image_url"`
	Title                 string              `json:"title"`
	Blocks                []ReviewEditorBlock `json:"blocks"`
	SortOrder             int                 `json:"sort_order"`
	DraftRelationID       uuid.UUID           `json:"draft_relation_id"`
	PublishedRelationID   *uuid.UUID          `json:"published_relation_id"`
	PublishedVersion      *int64              `json:"published_version"`
	HasUnpublishedChanges bool                `json:"has_unpublished_changes"`
	DeletedAt             *time.Time          `json:"deleted_at,omitempty"`
	UpdatedAt             time.Time           `json:"updated_at"`
}
type WorkCommand struct {
	ActorID, IdentityLinkID, OperationID, WorkID uuid.UUID
	RequestID, Action, Reason                    string
	ExpectedVersion                              int64
	Draft                                        WorkDraft
	SortOrder                                    int
}
type WorkDraft struct {
	InstanceID            uuid.UUID           `json:"instance_id"`
	AuthorID              uuid.UUID           `json:"author_id"`
	ExpectedTargetVersion int64               `json:"expected_target_version"`
	Kind                  string              `json:"kind"`
	CoverImageURL         string              `json:"cover_image_url"`
	Title                 string              `json:"title"`
	Blocks                []ReviewEditorBlock `json:"blocks"`
	SortOrder             int                 `json:"sort_order"`
}
type WorkQuery struct {
	InstanceID, AuthorID *uuid.UUID
	Kind, Status         string
	Page, PageSize       int
}
type WorkPage struct {
	Items    []Work `json:"items"`
	Page     int    `json:"page"`
	PageSize int    `json:"page_size"`
	Total    int64  `json:"total"`
}
type WorkActor struct {
	ActorID, IdentityLinkID uuid.UUID
	RequestID               string
}
type WorksWorkflow interface {
	ListWorks(context.Context, WorkActor, WorkQuery) (WorkPage, error)
	GetWork(context.Context, WorkActor, uuid.UUID) (Work, error)
	WriteWork(context.Context, WorkCommand) (Work, error)
}
type PublicWork struct {
	ID            uuid.UUID `json:"id"`
	InstanceID    uuid.UUID `json:"instance_id"`
	InstanceTitle string    `json:"instance_title"`
	AuthorName    string    `json:"author_name"`
	AuthorAvatar  string    `json:"author_avatar"`
	Kind          string    `json:"kind"`
	CoverImageURL string    `json:"cover_image_url"`
	Title         string    `json:"title"`
	SortOrder     int       `json:"sort_order"`
	PublishedAt   time.Time `json:"published_at"`
}
type PublicWorkPage struct {
	Items    []PublicWork `json:"items"`
	Page     int          `json:"page"`
	PageSize int          `json:"page_size"`
	Total    int64        `json:"total"`
}
type PublicWorksReader interface {
	ListPublicWorkActivities(context.Context, int, int) (PublicWorkActivityPage, error)
	ListPublicWorks(context.Context, WorkQuery) (PublicWorkPage, error)
	ReadPublicWork(context.Context, uuid.UUID) (PublicWork, PublicReviewDetail, error)
}
type PublicWorkActivity struct {
	InstanceID    uuid.UUID `json:"instance_id"`
	Title         string    `json:"title"`
	CoverImageURL string    `json:"cover_image_url"`
	WorkCount     int64     `json:"work_count"`
}
type PublicWorkActivityPage struct {
	Items    []PublicWorkActivity `json:"items"`
	Page     int                  `json:"page"`
	PageSize int                  `json:"page_size"`
	Total    int64                `json:"total"`
}
