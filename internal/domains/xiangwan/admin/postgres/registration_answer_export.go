package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/requestctx"
	"github.com/google/uuid"
)

func answerDisplay(options []activity.QuestionnaireOption, values []string, fieldType string) string {
	if fieldType != "single_choice" && fieldType != "multiple_choice" && fieldType != "area" {
		return strings.Join(values, "、")
	}
	labels := make(map[string]activity.QuestionnaireOption, len(options))
	for _, o := range options {
		labels[o.Code] = o
	}
	result := make([]string, 0, len(values))
	for _, v := range values {
		code, input, hasInput := strings.Cut(v, ":")
		o, ok := labels[code]
		if !ok {
			result = append(result, v)
		} else if o.AllowInput && hasInput {
			result = append(result, o.Label+"："+input)
		} else {
			result = append(result, o.Label)
		}
	}
	return strings.Join(result, "、")
}

// Full answers are an explicit, purpose-bound export, not an extension of the
// metadata-only summary. Count, answers and audit share a repeatable snapshot.
func (catalog *Catalog) ExportRegistrationAnswers(ctx context.Context, principal xiangwanadmin.Principal, filter xiangwanadmin.RegistrationFilter, purpose string) (xiangwanadmin.AnswerExport, error) {
	empty := xiangwanadmin.AnswerExport{}
	if !catalog.valid(ctx) || principal.PrincipalID == uuid.Nil || principal.IdentityLinkID == uuid.Nil || !validOptionalID(filter.SeriesID) || !validOptionalID(filter.InstanceID) || !validOptionalID(filter.SessionID) || !validParticipationState(filter.ParticipationState) || (purpose != "activity_coordination" && purpose != "event_followup") {
		return empty, xiangwanadmin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return empty, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = catalog.lockSensitiveReadGeneration(ctx, tx); err != nil {
		return empty, err
	}
	if err = catalog.authorizer.RequireActivityOperatorIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID); err != nil {
		return empty, err
	}
	if err = catalog.authorizer.lockRegistrationReadIdentity(ctx, tx, principal.PrincipalID, principal.IdentityLinkID, filter.SessionID); err != nil {
		return empty, err
	}
	args := []any{catalog.tenantID, nullableUUID(filter.SeriesID), nullableUUID(filter.InstanceID), nullableUUID(filter.SessionID), filter.ParticipationState, principal.PrincipalID, principal.IdentityLinkID}
	result := xiangwanadmin.AnswerExport{Rows: make([]xiangwanadmin.AnswerExportRow, 0), AsOf: catalog.now().UTC()}
	if err = tx.QueryRowContext(ctx, registrationCountSQL, args...).Scan(&result.Total); err != nil {
		return empty, err
	}
	if result.Total > xiangwanadmin.MaxRegistrationExportRows {
		return empty, xiangwanadmin.ErrRegistrationExportTooLarge
	}
	joins := strings.Replace(registrationFilterSQL, "WHERE registration.tenant_id = $1", `LEFT JOIN xiangwan_registration_answers AS answer
 ON answer.tenant_id=registration.tenant_id AND answer.registration_id=registration.id
 WHERE registration.tenant_id = $1`, 1)
	rows, err := tx.QueryContext(ctx, `SELECT registration.id,COALESCE(snapshot.contact_name,''),instance.title,session.title,
 COALESCE(answer.field_label,''),COALESCE(answer.field_type,''),COALESCE(answer.options,'[]'::JSONB),COALESCE(answer.answer_values,'[]'::JSONB) `+joins+`
 ORDER BY registration.created_at DESC,registration.id DESC,answer.sort_order ASC LIMIT 100001`, args...)
	if err != nil {
		return empty, err
	}
	defer rows.Close()
	byteCount := 256 // Reserve CSV header/BOM and conservatively include quoting below.
	seen := make(map[uuid.UUID]bool)
	for rows.Next() {
		var row xiangwanadmin.AnswerExportRow
		var fieldType string
		var optionsJSON, valuesJSON []byte
		var options []activity.QuestionnaireOption
		var values []string
		if err = rows.Scan(&row.RegistrationID, &row.Name, &row.InstanceTitle, &row.SessionTitle, &row.Question, &fieldType, &optionsJSON, &valuesJSON); err != nil {
			return empty, err
		}
		if err = json.Unmarshal(optionsJSON, &options); err != nil {
			return empty, err
		}
		if err = json.Unmarshal(valuesJSON, &values); err != nil {
			return empty, err
		}
		row.Answer = answerDisplay(options, values, fieldType)
		for _, cell := range []string{row.Name, row.InstanceTitle, row.SessionTitle, row.Question, row.Answer, row.RegistrationID.String()} {
			byteCount += len(cell) + strings.Count(cell, "\"") + 3 // surrounding quotes and formula-prefix headroom
		}
		byteCount += 6 // delimiters/newline
		if len(result.Rows) >= 100000 || byteCount > 20*1024*1024 {
			return empty, xiangwanadmin.ErrRegistrationExportTooLarge
		}
		result.Rows = append(result.Rows, row)
		seen[row.RegistrationID] = true
	}
	if err = rows.Err(); err != nil {
		return empty, err
	}
	if err = rows.Close(); err != nil {
		return empty, err
	}
	if int64(len(seen)) != result.Total {
		return empty, fmt.Errorf("answer export snapshot count mismatch")
	}
	requestID := requestctx.RequestID(ctx)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at)
 VALUES($1,$2,$3,'registration.answer_export','tenant',$2,$4,jsonb_build_object('identity_link_id',$5::TEXT,'purpose',$6::TEXT,'series_id',$7::TEXT,'instance_id',$8::TEXT,'session_id',$9::TEXT,'participation_status',$10::TEXT,'registration_count',$11::BIGINT,'row_count',$12::INTEGER),$13,$13)`, uuid.New(), catalog.tenantID, principal.PrincipalID, requestID, principal.IdentityLinkID.String(), purpose, nullableUUID(filter.SeriesID), nullableUUID(filter.InstanceID), nullableUUID(filter.SessionID), filter.ParticipationState, result.Total, len(result.Rows), result.AsOf)
	if err != nil {
		return empty, fmt.Errorf("audit answer export: %w", err)
	}
	if err = tx.Commit(); err != nil {
		return empty, err
	}
	return result, nil
}
