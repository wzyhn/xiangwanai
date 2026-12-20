package xiangwanapi

import (
	"bytes"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"io"
	"net/http"
	"time"
)

type refundNotificationDecoder interface {
	Decode(context.Context, *http.Request) (refund.VerifiedNotification, error)
}
type refundNotificationProcessor interface {
	ProcessVerifiedNotification(context.Context, refund.VerifiedNotification) error
}
type WeChatRefundNotificationHandler struct {
	decoder   refundNotificationDecoder
	processor refundNotificationProcessor
}

func NewWeChatRefundNotificationHandler(decoder refundNotificationDecoder, processor refundNotificationProcessor) *WeChatRefundNotificationHandler {
	return &WeChatRefundNotificationHandler{decoder, processor}
}
func (h *WeChatRefundNotificationHandler) RegisterRoutes(group *gin.RouterGroup) {
	group.POST("/integrations/wechat-pay/refund-notifications", h.Receive)
}
func (h *WeChatRefundNotificationHandler) Receive(c *gin.Context) {
	if h == nil || h.decoder == nil || h.processor == nil {
		writeWeChatPaymentNotificationFailure(c, http.StatusServiceUnavailable, "temporary failure")
		return
	}
	if len(c.Request.URL.Query()) != 0 || len(c.Request.Header.Values("Content-Type")) != 1 || c.ContentType() != "application/json" || len(c.Request.Header.Values("Idempotency-Key")) != 0 || !validWeChatPaymentNotificationHeaders(c.Request.Header) {
		writeWeChatPaymentNotificationFailure(c, http.StatusBadRequest, "invalid notification")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	c.Request = c.Request.WithContext(ctx)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxWeChatPaymentNotificationBodyBytes)
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeWeChatPaymentNotificationFailure(c, http.StatusRequestEntityTooLarge, "notification is too large")
		} else {
			writeWeChatPaymentNotificationFailure(c, http.StatusBadRequest, "invalid notification")
		}
		return
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	notification, err := h.decoder.Decode(ctx, c.Request)
	if err != nil {
		writeWeChatPaymentNotificationFailure(c, http.StatusBadRequest, "invalid notification")
		return
	}
	if err = h.processor.ProcessVerifiedNotification(ctx, notification); err != nil {
		writeWeChatPaymentNotificationFailure(c, http.StatusServiceUnavailable, "temporary failure")
		return
	}
	c.Status(http.StatusNoContent)
}
