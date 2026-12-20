package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"encoding/csv"
	"errors"
	"fmt"
	"github.com/gin-gonic/gin"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
)

func (handler *AdminCatalogHandler) ExportRegistrations(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c, "series_id", "instance_id", "session_id", "participation_status") {
		return
	}
	seriesID, ok := parseOptionalAdminUUID(c, "series_id")
	if !ok {
		return
	}
	instanceID, ok := parseOptionalAdminUUID(c, "instance_id")
	if !ok {
		return
	}
	sessionID, ok := parseOptionalAdminUUID(c, "session_id")
	if !ok {
		return
	}
	catalog, ok := handler.catalog.(xiangwanadmin.RegistrationExportCatalog)
	if !ok {
		writeError(c, fmt.Errorf("masked registration export unavailable"))
		return
	}
	result, err := catalog.ExportRegistrations(c.Request.Context(), principal, xiangwanadmin.RegistrationFilter{SeriesID: seriesID, InstanceID: instanceID, SessionID: sessionID, ParticipationState: c.Query("participation_status")})
	if errors.Is(err, xiangwanadmin.ErrRegistrationExportTooLarge) {
		writeError(c, errx.NewBadRequest("报名名单超过 10,000 条，请按系列、期次或场次缩小筛选"))
		return
	}
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", "attachment; filename=xiangwan-masked-registrations.csv")
	c.Header("X-Xiangwan-Total", strconv.FormatInt(result.Total, 10))
	c.Header("X-Xiangwan-As-Of", result.AsOf.Format(time.RFC3339Nano))
	c.Status(http.StatusOK)
	_, _ = c.Writer.Write([]byte{0xef, 0xbb, 0xbf})
	writer := csv.NewWriter(c.Writer)
	_ = writer.Write([]string{"registration_id", "series_id", "instance_id", "session_id", "instance_title", "session_title", "session_start_at", "session_end_at", "contact_name_masked", "contact_phone_masked", "participation_status", "payment_status", "refund_status", "checkin_status", "created_at"})
	for _, item := range result.Items {
		row := projectAdminRegistration(item)
		cells := []string{row.ID, row.SeriesID, row.InstanceID, row.SessionID, row.InstanceTitle, row.SessionTitle, exportString(row.SessionStartAt), exportString(row.SessionEndAt), row.ContactName, row.ContactPhone, row.ParticipationStatus, exportString(row.PaymentStatus), exportString(row.RefundStatus), row.CheckinStatus, row.CreatedAt}
		for i := range cells {
			cells[i] = safeAdminCSVCell(cells[i])
		}
		_ = writer.Write(cells)
	}
	writer.Flush()
	if err = writer.Error(); err != nil {
		_ = c.Error(err)
	}
}

func safeAdminCSVCell(value string) string {
	trimmed := strings.TrimLeftFunc(value, unicode.IsSpace)
	if trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
		return "'" + value
	}
	return value
}

func exportString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
