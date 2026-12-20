package xiangwanapi

import (
	"encoding/csv"
	"errors"
	"fmt"
	"strconv"
	"time"

	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func (handler *AdminCatalogHandler) ExportRegistrationAnswers(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c, "series_id", "instance_id", "session_id", "participation_status", "purpose") {
		return
	}
	if c.Query("purpose") != "activity_coordination" && c.Query("purpose") != "event_followup" {
		writeError(c, errx.NewBadRequest("请选择有效的答卷导出用途"))
		return
	}
	series, ok := parseOptionalAdminUUID(c, "series_id")
	if !ok {
		return
	}
	instance, ok := parseOptionalAdminUUID(c, "instance_id")
	if !ok {
		return
	}
	session, ok := parseOptionalAdminUUID(c, "session_id")
	if !ok {
		return
	}
	catalog, ok := handler.catalog.(xiangwanadmin.AnswerExportCatalog)
	if !ok {
		writeError(c, fmt.Errorf("answer export unavailable"))
		return
	}
	result, err := catalog.ExportRegistrationAnswers(c.Request.Context(), principal, xiangwanadmin.RegistrationFilter{SeriesID: series, InstanceID: instance, SessionID: session, ParticipationState: c.Query("participation_status")}, c.Query("purpose"))
	if errors.Is(err, xiangwanadmin.ErrRegistrationExportTooLarge) {
		writeError(c, errx.NewBadRequest("答卷超过导出上限（10,000 人、100,000 行或 20 MB），请缩小筛选"))
		return
	}
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", "attachment; filename=xiangwan-questionnaire-answers.csv")
	c.Header("X-Xiangwan-Total", strconv.FormatInt(result.Total, 10))
	c.Header("X-Xiangwan-As-Of", result.AsOf.Format(time.RFC3339Nano))
	_, _ = c.Writer.Write([]byte{0xef, 0xbb, 0xbf})
	writer := csv.NewWriter(c.Writer)
	_ = writer.Write([]string{"报名人", "活动", "场次", "题目", "答卷内容", "报名号"})
	for _, row := range result.Rows {
		cells := []string{row.Name, row.InstanceTitle, row.SessionTitle, row.Question, row.Answer, row.RegistrationID.String()}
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

func (handler *AdminCatalogHandler) GetRecordContact(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c, "purpose") {
		return
	}
	if c.Query("purpose") != "activity_coordination" {
		writeError(c, errx.NewBadRequest("请选择有效的联系人查看用途"))
		return
	}
	kind, value := "order", c.Param("order_id")
	if value == "" {
		kind, value = "refund", c.Param("case_id")
	}
	id, err := uuid.Parse(value)
	if err != nil || id == uuid.Nil {
		writeError(c, errx.NewBadRequest("invalid record ID"))
		return
	}
	catalog, ok := handler.catalog.(xiangwanadmin.RecordContactCatalog)
	if !ok {
		writeError(c, fmt.Errorf("record contact unavailable"))
		return
	}
	result, err := catalog.GetRecordContact(c.Request.Context(), principal, kind, id, c.Query("purpose"))
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}
