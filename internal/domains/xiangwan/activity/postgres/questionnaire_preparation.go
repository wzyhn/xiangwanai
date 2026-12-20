package activitypostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
)

var ErrQuestionnairePreparationConflict = errors.New("questionnaire preparation changed")
var ErrQuestionnairePreparationUnavailable = errors.New("questionnaire preparation unavailable")

func (r *Repository) EnableQuestionnairePreparation() { r.scopedQuestionnaires = true }
func (r *Repository) readQuestionnaireScope(ctx context.Context, tenant uuid.UUID, q *activity.SessionQuestionnaire) error {
	var definition uuid.NullUUID
	err := r.db.queryRowContext(ctx, `SELECT scope,series_definition_id FROM xiangwan_instance_questionnaires WHERE tenant_id=$1 AND instance_id=$2 AND assignment_version=(SELECT MAX(assignment_version) FROM xiangwan_instance_questionnaires WHERE tenant_id=$1 AND instance_id=$2) AND questionnaire_version_id=$3`, tenant, q.InstanceID, q.QuestionnaireVersionID).Scan(&q.Scope, &definition)
	if err != nil {
		return ErrQuestionnairePreparationConflict
	}
	if definition.Valid {
		q.SeriesDefinitionID = &definition.UUID
	}
	return nil
}
func (r *Repository) readSavedQuestionnaireAnswers(ctx context.Context, tenant, principal uuid.UUID, q activity.SessionQuestionnaire) ([]activity.QuestionnaireAnswer, error) {
	var raw []byte
	err := r.db.queryRowContext(ctx, `SELECT response.answers FROM xiangwan_questionnaire_responses response
 JOIN xiangwan_activity_instances current ON current.tenant_id=response.tenant_id AND current.series_id=response.series_id AND current.id=$3
 WHERE response.tenant_id=$1 AND response.principal_id=$2
 AND (( $5='series' AND response.scope='series' AND response.series_definition_id=$6 ) OR ($5='instance' AND response.scope='instance' AND response.instance_id=$3 AND response.questionnaire_version_id=$4))
 AND EXISTS(SELECT 1 FROM principals WHERE id=$2 AND status='active' AND deleted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM xiangwan_data_rights_cases WHERE tenant_id=$1 AND principal_id=$2 AND request_type='deletion' AND request_scope IN ('all_xiangwan_data','activity_participation') AND status<>'rejected')
 ORDER BY response.created_at DESC,response.id DESC LIMIT 1`, tenant, principal, q.InstanceID, q.QuestionnaireVersionID, q.Scope, q.SeriesDefinitionID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return []activity.QuestionnaireAnswer{}, nil
	}
	if err != nil {
		return nil, err
	}
	var values map[string][]string
	if err = json.Unmarshal(raw, &values); err != nil {
		return nil, err
	}
	answers := []activity.QuestionnaireAnswer{}
	for _, f := range q.Fields {
		answers = append(answers, activity.QuestionnaireAnswer{FieldID: f.FieldID, Values: values[f.Code]})
	}
	return activity.NormalizeQuestionnaireAnswers(q, answers)
}

// QuestionnairePreparationStore owns private, pre-registration answers. It creates no participation or order.
type QuestionnairePreparationStore struct {
	db                     *sql.DB
	tenant, generation     uuid.UUID
	privacy, contact       string
	enabled, paidAvailable bool
}

func NewQuestionnairePreparationStore(db *sql.DB, tenant, generation uuid.UUID, privacy, contact string, enabled, paidAvailable bool) *QuestionnairePreparationStore {
	return &QuestionnairePreparationStore{db, tenant, generation, privacy, contact, enabled, paidAvailable}
}
func (s *QuestionnairePreparationStore) SaveQuestionnaireAnswers(ctx context.Context, principal, session, operation, expected uuid.UUID, answers []activity.QuestionnaireAnswer) error {
	if s == nil || s.db == nil || ctx == nil || principal == uuid.Nil || session == uuid.Nil || operation == uuid.Nil || operation.Version() != 4 || expected == uuid.Nil || len(answers) > activity.MaxQuestionnaireFields {
		return activity.ErrInvalidQuestionnaireAnswers
	}
	if !s.enabled || activity.CurrentPolicyVersion(ctx, "privacy", s.privacy) == "" || activity.CurrentPolicyVersion(ctx, "manual_contact", s.contact) == "" {
		return ErrQuestionnairePreparationUnavailable
	}
	raw, _ := json.Marshal(struct {
		Session, Version uuid.UUID
		Answers          []activity.QuestionnaireAnswer
	}{session, expected, answers})
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "xiangwan/questionnaire/"+s.tenant.String()+"/"+principal.String()+"/"+operation.String()); err != nil {
		return err
	}
	var epoch int64
	if err = tx.QueryRowContext(ctx, `SELECT write_epoch FROM xiangwan_runtime_generations WHERE singleton_id=1 AND scope_key='wq-xiangwan' AND tenant_id=$1 AND active_generation_id=$2 AND write_epoch>0 AND bootstrap_completed_at IS NOT NULL FOR SHARE`, s.tenant, s.generation).Scan(&epoch); err != nil {
		return ErrQuestionnairePreparationUnavailable
	}
	var live bool
	if err = tx.QueryRowContext(ctx, `SELECT true FROM principals WHERE id=$1 AND status='active' AND deleted_at IS NULL FOR SHARE`, principal).Scan(&live); err != nil {
		return ErrQuestionnairePreparationUnavailable
	}
	var deleted bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_data_rights_cases WHERE tenant_id=$1 AND principal_id=$2 AND request_type='deletion' AND request_scope IN ('all_xiangwan_data','activity_participation') AND status<>'rejected')`, s.tenant, principal).Scan(&deleted); err != nil {
		return err
	}
	if deleted {
		return ErrQuestionnairePreparationUnavailable
	}
	var prior string
	err = tx.QueryRowContext(ctx, `SELECT request_digest FROM xiangwan_questionnaire_responses WHERE tenant_id=$1 AND principal_id=$2 AND operation_id=$3`, s.tenant, principal, operation).Scan(&prior)
	if err == nil {
		if prior != digest {
			return ErrQuestionnairePreparationConflict
		}
		return tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var series, instance uuid.UUID
	if err = tx.QueryRowContext(ctx, `SELECT i.series_id,i.id FROM xiangwan_activity_instances i JOIN xiangwan_activity_sessions session ON session.tenant_id=i.tenant_id AND session.instance_id=i.id WHERE i.tenant_id=$1 AND session.id=$2`, s.tenant, session).Scan(&series, &instance); err != nil {
		return ErrQuestionnairePreparationUnavailable
	}
	if err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_activity_series WHERE tenant_id=$1 AND id=$2 AND status='active' AND current_public_instance_id=$3 FOR SHARE`, s.tenant, series, instance).Scan(&live); err != nil {
		return ErrQuestionnairePreparationConflict
	}
	if err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 AND status='published' FOR SHARE`, s.tenant, instance).Scan(&live); err != nil {
		return ErrQuestionnairePreparationConflict
	}
	var price int64
	if err = tx.QueryRowContext(ctx, `SELECT price_cents FROM xiangwan_activity_sessions WHERE tenant_id=$1 AND id=$2 AND instance_id=$3 AND status='published' AND registration_start_at<=now() AND registration_end_at>now() AND session_end_at>now() AND confirmed_registration_count+active_hold_count<capacity FOR SHARE`, s.tenant, session, instance).Scan(&price); err != nil {
		return ErrQuestionnairePreparationConflict
	}
	if price > 0 && !s.paidAvailable {
		return ErrQuestionnairePreparationUnavailable
	}
	if err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_brand_profiles WHERE tenant_id=$1 AND lifecycle_status='active' FOR SHARE`, s.tenant).Scan(&live); err != nil {
		return ErrQuestionnairePreparationUnavailable
	}
	if err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_registration_contact_defaults contact JOIN principals p ON p.id=contact.principal_id WHERE contact.tenant_id=$1 AND contact.principal_id=$2 AND length(trim(p.nickname))>0 AND contact.phone_e164<>'' AND contact.privacy_policy_version=$3 AND contact.contact_policy_version=$4 FOR SHARE OF contact`, s.tenant, principal, activity.CurrentPolicyVersion(ctx, "privacy", s.privacy), activity.CurrentPolicyVersion(ctx, "manual_contact", s.contact)).Scan(&live); err != nil {
		return ErrQuestionnairePreparationConflict
	}
	repo := NewRepository(tx)
	repo.EnableQuestionnairePreparation()
	q, err := repo.ReadSessionQuestionnaire(ctx, s.tenant, session)
	if err != nil {
		return err
	}
	if q.QuestionnaireVersionID != expected {
		return ErrQuestionnairePreparationConflict
	}
	normalized, err := activity.NormalizeQuestionnaireAnswers(q, answers)
	if err != nil {
		return err
	}
	values := map[string][]string{}
	byID := map[uuid.UUID][]string{}
	for _, answer := range normalized {
		byID[answer.FieldID] = answer.Values
	}
	for _, field := range q.Fields {
		values[field.Code] = byID[field.FieldID]
	}
	body, err := json.Marshal(values)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_questionnaire_responses(id,tenant_id,principal_id,series_id,instance_id,questionnaire_version_id,series_definition_id,scope,answers,operation_id,request_digest,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,clock_timestamp())`, uuid.New(), s.tenant, principal, series, instance, q.QuestionnaireVersionID, q.SeriesDefinitionID, q.Scope, string(body), operation, digest)
	if err != nil {
		return err
	}
	return tx.Commit()
}
