package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"fmt"
	"github.com/gin-gonic/gin"
	"net/http"
	"time"
)

func (h *AdminCatalogHandler) PreviewBoundMedia(c *gin.Context) {
	p, ok := h.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	service, ok := h.mediaUploads.(admin.ReviewMediaSafetyService)
	if !ok {
		writeError(c, errx.NewInternal("private media unavailable"))
		return
	}
	instance, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeReviewMediaUploadError(c, admin.ErrInvalidMediaUpload)
		return
	}
	file, err := parseCanonicalUUID(c.Param("file_id"))
	if err != nil {
		writeReviewMediaUploadError(c, admin.ErrInvalidMediaUpload)
		return
	}
	preview, err := service.OpenBoundReviewMediaPreview(c.Request.Context(), p, instance, file)
	if err != nil {
		writeReviewMediaUploadError(c, err)
		return
	}
	if preview.Reader == nil {
		writeReviewMediaUploadError(c, admin.ErrMediaUploadConflict)
		return
	}
	defer preview.Reader.Close()
	extension := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "audio/mpeg": "mp3", "application/pdf": "pdf"}[preview.MIME]
	if extension == "" || preview.Size <= 0 {
		writeReviewMediaUploadError(c, admin.ErrMediaUploadConflict)
		return
	}
	_ = http.NewResponseController(c.Writer).SetWriteDeadline(time.Now().Add(5 * time.Minute))
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "sandbox")
	c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=review-%s.%s", file, extension))
	c.Header("Content-Type", preview.MIME)
	serveMediaContent(c, "", preview.Reader)
}

func (handler *AdminCatalogHandler) GetReviewMediaUpload(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	service, ok := handler.mediaUploads.(admin.ReviewMediaSafetyService)
	if !ok {
		writeError(c, errx.NewInternal("media safety unavailable"))
		return
	}
	id, err := parseCanonicalUUID(c.Param("file_id"))
	if err != nil {
		writeReviewMediaUploadError(c, admin.ErrInvalidMediaUpload)
		return
	}
	value, err := service.GetReviewMediaUpload(c.Request.Context(), principal, id)
	if err != nil {
		writeReviewMediaUploadError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, projectReviewMediaUpload(value))
}
func (handler *AdminCatalogHandler) ReviewMediaSafety(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	service, ok := handler.mediaUploads.(admin.ReviewMediaSafetyService)
	if !ok {
		writeError(c, errx.NewInternal("media safety unavailable"))
		return
	}
	id, err := parseCanonicalUUID(c.Param("file_id"))
	if err != nil {
		writeReviewMediaUploadError(c, admin.ErrInvalidMediaUpload)
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var p struct {
		SHA256   string `json:"sha256"`
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
	}
	if err = decodeAdminCatalogJSON(c, &p); err != nil {
		writeError(c, err)
		return
	}
	result, err := service.ReviewMediaSafety(c.Request.Context(), principal, admin.ReviewMediaSafetyCommand{OperationID: operation, FileID: id, SHA256: p.SHA256, Decision: p.Decision, Reason: p.Reason, RequestID: adminRequestID(c)})
	if err != nil {
		writeReviewMediaUploadError(c, err)
		return
	}
	response.OK(c, result)
}
