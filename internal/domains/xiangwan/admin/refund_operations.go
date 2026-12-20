package xiangwanadmin

import (
	"context"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/google/uuid"
)

type RefundAction string

const (
	RefundActionStart    RefundAction = "start"
	RefundActionFail     RefundAction = "fail"
	RefundActionComplete RefundAction = "complete"
	RefundActionReject   RefundAction = "reject"
)

type RefundActionCommand struct {
	ActorID               uuid.UUID
	IdentityLinkID        uuid.UUID
	OperationID           uuid.UUID
	CaseID                uuid.UUID
	ExpectedVersion       int64
	Action                RefundAction
	SuccessfulRefundCents int64
	ExternalRefundID      string
	EvidenceReference     string
	FailureReason         string
	OperatorNote          string
}

type RefundActionResult struct {
	CaseID                uuid.UUID
	Status                refund.Status
	Version               int64
	SuccessfulRefundCents int64
	EventSequence         int64
}

type RefundOperator interface {
	TransitionRefund(context.Context, RefundActionCommand) (RefundActionResult, error)
}

type AutomaticRefundApproval struct {
	ActorID, IdentityLinkID, OperationID, CaseID uuid.UUID
	ExpectedVersion                              int64
	RefundCents                                  int64
	OperatorNote, RequestID                      string
}
type AutomaticRefundExecution struct {
	Status       string    `json:"status"`
	OutRefundNo  string    `json:"out_refund_no"`
	RefundCents  string    `json:"refund_cents"`
	AttemptCount int64     `json:"attempt_count"`
	LastError    string    `json:"last_error"`
	UpdatedAt    time.Time `json:"updated_at"`
}
type AutomaticRefundStatus struct {
	Available         bool                      `json:"available"`
	UnavailableReason string                    `json:"unavailable_reason,omitempty"`
	Execution         *AutomaticRefundExecution `json:"execution,omitempty"`
}
type AutomaticRefundService interface {
	GetAutomaticRefund(context.Context, Principal, uuid.UUID) (AutomaticRefundStatus, error)
	ApproveAutomaticRefund(context.Context, AutomaticRefundApproval) (AutomaticRefundExecution, error)
}
