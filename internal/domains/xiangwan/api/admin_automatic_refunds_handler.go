package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"errors"
	"github.com/gin-gonic/gin"
	"strconv"
)

func (h *AdminCatalogHandler) SetAutomaticRefundService(s admin.AutomaticRefundService) {
	if h != nil {
		h.automaticRefunds = s
	}
}
func (h *AdminCatalogHandler) GetAutomaticRefund(c *gin.Context) {
	p, ok := h.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	if h.automaticRefunds == nil {
		writeError(c, errx.NewInternal("automatic refund unavailable"))
		return
	}
	id, err := parseCanonicalUUID(c.Param("case_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid refund case"))
		return
	}
	result, err := h.automaticRefunds.GetAutomaticRefund(c.Request.Context(), p, id)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, result)
}
func (h *AdminCatalogHandler) ApproveAutomaticRefund(c *gin.Context) {
	p, ok := h.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	if h.automaticRefunds == nil {
		writeError(c, errx.NewInternal("automatic refund unavailable"))
		return
	}
	id, err := parseCanonicalUUID(c.Param("case_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid refund case"))
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var body struct {
		ExpectedVersion int64  `json:"expected_version"`
		RefundCents     string `json:"refund_cents"`
		OperatorNote    string `json:"operator_note"`
	}
	if err = decodeAdminCatalogJSON(c, &body); err != nil {
		writeError(c, err)
		return
	}
	amount, err := strconv.ParseInt(body.RefundCents, 10, 64)
	if err != nil || amount <= 0 || strconv.FormatInt(amount, 10) != body.RefundCents {
		writeError(c, errx.NewBadRequest("退款金额必须为正整数分"))
		return
	}
	value, err := h.automaticRefunds.ApproveAutomaticRefund(c.Request.Context(), admin.AutomaticRefundApproval{ActorID: p.PrincipalID, IdentityLinkID: p.IdentityLinkID, OperationID: operation, CaseID: id, ExpectedVersion: body.ExpectedVersion, RefundCents: amount, OperatorNote: body.OperatorNote, RequestID: adminRequestID(c)})
	if err != nil {
		switch {
		case errors.Is(err, refund.ErrInsufficientFunds):
			writeError(c, errx.NewConflict("商户退款资金不足，尚未批准或发起退款，请核对商户余额"))
		case errors.Is(err, refund.ErrFundingUnavailable), errors.Is(err, refund.ErrExecutionDisabled):
			writeError(c, errx.NewConflict("结算状态或商户资金暂时无法可靠核验，尚未批准或发起退款，请继续人工处理或稍后重试"))
		case errors.Is(err, refund.ErrExecutionConflict):
			writeError(c, errx.NewConflict("退款状态或金额已变化，请刷新核对"))
		default:
			writeAdminCatalogError(c, err)
		}
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, value)
}
