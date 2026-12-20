package postgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypg "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
)

type questionnaireAssignmentMetadata struct {
	Enabled            bool
	Scope              string
	SeriesDefinitionID *uuid.UUID
}

func (catalog *Catalog) EnableQuestionnairePreparation() { catalog.scopedQuestionnaires = true }
func (catalog *Catalog) appendQuestionnaireAssignment(ctx context.Context, tx *activityWriteTransaction, instance, actor, definition uuid.UUID, m questionnaireAssignmentMetadata) error {
	var q any
	if m.Enabled {
		q = definition
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO xiangwan_instance_questionnaires(tenant_id,instance_id,questionnaire_version_id,assignment_version,assigned_by,assigned_at,enabled,scope,series_definition_id,retained_questionnaire_version_id)
 SELECT $1,$2,$3,COALESCE(MAX(assignment_version),0)+1,$4,$5,$6,$7,$8,$9 FROM xiangwan_instance_questionnaires WHERE tenant_id=$1 AND instance_id=$2`, catalog.tenantID, instance, q, actor, catalog.now().UTC(), m.Enabled, m.Scope, m.SeriesDefinitionID, uuid.NullUUID{UUID: definition, Valid: definition != uuid.Nil})
	return err
}
func readQuestionnaireSettings(ctx context.Context, db activitypg.DBTX, tenant, instance uuid.UUID) (admin.QuestionnaireSettings, error) {
	value := admin.QuestionnaireSettings{Scope: "instance"}
	var series uuid.UUID
	if err := db.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, tenant, instance).Scan(&series); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return value, admin.ErrTargetNotFound
		}
		return value, err
	}
	var q uuid.NullUUID
	err := db.QueryRowContext(ctx, `SELECT assignment_version,enabled,scope,COALESCE(questionnaire_version_id,retained_questionnaire_version_id) FROM xiangwan_instance_questionnaires WHERE tenant_id=$1 AND instance_id=$2 ORDER BY assignment_version DESC LIMIT 1`, tenant, instance).Scan(&value.Version, &value.Enabled, &value.Scope, &q)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return value, err
	}
	if err = db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM xiangwan_series_questionnaire_defaults WHERE tenant_id=$1 AND series_id=$2`, tenant, series).Scan(&value.SeriesVersion); err != nil {
		return value, err
	}
	if q.Valid {
		value.Questionnaire, err = readQuestionnaireVersion(ctx, db, tenant, instance, q.UUID)
	}
	return value, err
}
func readSeriesQuestionnaireDefaults(ctx context.Context, db activitypg.DBTX, tenant, series uuid.UUID) (admin.QuestionnaireSettings, error) {
	value := admin.QuestionnaireSettings{Scope: "series"}
	var source uuid.UUID
	var q uuid.NullUUID
	err := db.QueryRowContext(ctx, `SELECT version,enabled,source_instance_id,COALESCE(questionnaire_version_id,retained_questionnaire_version_id) FROM xiangwan_series_questionnaire_defaults WHERE tenant_id=$1 AND series_id=$2 ORDER BY version DESC LIMIT 1`, tenant, series).Scan(&value.SeriesVersion, &value.Enabled, &source, &q)
	if errors.Is(err, sql.ErrNoRows) {
		return value, nil
	}
	if err != nil {
		return value, err
	}
	if q.Valid {
		value.Questionnaire, err = readQuestionnaireVersion(ctx, db, tenant, source, q.UUID)
	}
	return value, err
}
func (catalog *Catalog) GetQuestionnaireSettings(ctx context.Context, p admin.Principal, id uuid.UUID) (admin.QuestionnaireSettings, error) {
	tx, err := catalog.beginAuthorizedRead(ctx, p)
	if err != nil {
		return admin.QuestionnaireSettings{}, err
	}
	defer func() { _ = tx.Rollback() }()
	value, err := readQuestionnaireSettings(ctx, tx, catalog.tenantID, id)
	if err != nil {
		return value, err
	}
	if err = catalog.auditQuestionnaireRead(ctx, tx, p, id, "instance"); err != nil {
		return value, err
	}
	return value, tx.Commit()
}
func (catalog *Catalog) GetSeriesQuestionnaireDefaults(ctx context.Context, p admin.Principal, id uuid.UUID) (admin.QuestionnaireSettings, error) {
	tx, err := catalog.beginAuthorizedRead(ctx, p)
	if err != nil {
		return admin.QuestionnaireSettings{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_activity_series WHERE tenant_id=$1 AND id=$2)`, catalog.tenantID, id).Scan(&exists); err != nil {
		return admin.QuestionnaireSettings{}, err
	}
	if !exists {
		return admin.QuestionnaireSettings{}, admin.ErrTargetNotFound
	}
	value, err := readSeriesQuestionnaireDefaults(ctx, tx, catalog.tenantID, id)
	if err != nil {
		return value, err
	}
	if err = catalog.auditQuestionnaireRead(ctx, tx, p, id, "series"); err != nil {
		return value, err
	}
	return value, tx.Commit()
}
func (catalog *Catalog) auditQuestionnaireRead(ctx context.Context, tx *sql.Tx, p admin.Principal, id uuid.UUID, kind string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at) VALUES($1,$2,$3,'questionnaire.settings_read',$4,$5,$6,'{}',now(),now())`, uuid.New(), catalog.tenantID, p.PrincipalID, kind, id, "questionnaire-settings-read")
	return err
}
func normalizeQuestionnaireConfiguration(c admin.QuestionnaireConfiguration) (admin.QuestionnaireConfiguration, error) {
	c.PrivacyPurpose = strings.TrimSpace(c.PrivacyPurpose)
	c.PrivacyPolicyVersion = strings.TrimSpace(c.PrivacyPolicyVersion)
	c.Fields = normalizeQuestionnaireFields(c.Fields)
	if c.ExpectedVersion < 0 || c.ExpectedSeriesVersion < 0 || (c.Scope != "instance" && c.Scope != "series") || c.Enabled && !c.Inherit && len(c.Fields) == 0 || len(c.Fields) > activity.MaxQuestionnaireFields {
		return c, admin.ErrInvalidCatalogRequest
	}
	if len(c.Fields) > 0 && (!questionnairePolicyVersionPattern.MatchString(c.PrivacyPolicyVersion) || len([]rune(c.PrivacyPurpose)) < 1 || len([]rune(c.PrivacyPurpose)) > 500) {
		return c, admin.ErrInvalidCatalogRequest
	}
	return c, nil
}

func sameQuestionnaireConfiguration(settings admin.QuestionnaireSettings, configuration admin.QuestionnaireConfiguration) bool {
	if settings.Version == 0 || settings.Enabled != configuration.Enabled || settings.Scope != configuration.Scope {
		return false
	}
	current := settings.Questionnaire
	if current == nil {
		return len(configuration.Fields) == 0
	}
	if current.PrivacyPurpose != configuration.PrivacyPurpose || current.PrivacyPolicyVersion != configuration.PrivacyPolicyVersion {
		return false
	}
	return slices.EqualFunc(current.Fields, configuration.Fields, func(field, requested activity.QuestionnaireField) bool {
		if field.Code != requested.Code || field.Type != requested.Type || field.Label != requested.Label ||
			field.HelpText != requested.HelpText || field.Required != requested.Required ||
			nullableQuestionnaireInt(field.MaxLength) != nullableQuestionnaireInt(requested.MaxLength) ||
			nullableQuestionnaireInt(field.MaxSelections) != nullableQuestionnaireInt(requested.MaxSelections) ||
			!slices.Equal(field.Options, requested.Options) {
			return false
		}
		min, requestedMin := nullableQuestionnaireInt(field.MinLength), nullableQuestionnaireInt(requested.MinLength)
		if field.Type == activity.QuestionnaireFieldSingleLine || field.Type == activity.QuestionnaireFieldMultiline {
			// Text answers treat an omitted minimum as zero.
			if min == nil {
				min = 0
			}
			if requestedMin == nil {
				requestedMin = 0
			}
		}
		return min == requestedMin
	})
}

func (catalog *Catalog) ConfigureQuestionnaire(ctx context.Context, c admin.ConfigureQuestionnaireCommand) (result admin.QuestionnaireSettings, resultErr error) {
	defer func() {
		resultErr = catalog.auditRejectedCommand(ctx, c.ActorID, c.IdentityLinkID, c.OperationID, "questionnaire.configure", "instance", c.InstanceID, c.RequestID, resultErr)
	}()
	var err error
	c.Configuration, err = normalizeQuestionnaireConfiguration(c.Configuration)
	if c.Configuration.Inherit {
		return result, admin.ErrInvalidCatalogRequest
	}
	if err != nil || !catalog.valid(ctx) || !validWriteIdentity(c.ActorID, c.IdentityLinkID, c.OperationID, c.RequestID) || c.InstanceID == uuid.Nil {
		return result, admin.ErrInvalidCatalogRequest
	}
	digest, err := commandDigest(struct {
		Instance      uuid.UUID
		Configuration admin.QuestionnaireConfiguration
	}{c.InstanceID, c.Configuration})
	if err != nil {
		return result, err
	}
	tx, err := catalog.beginActivityWrite(ctx, c.ActorID, c.IdentityLinkID, c.OperationID)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	prior, replay, err := readOperation[admin.QuestionnaireSettings](ctx, tx, catalog.tenantID, c.ActorID, c.OperationID, "questionnaire.configure", digest)
	if err != nil {
		return result, err
	}
	if replay {
		return prior, tx.Commit()
	}
	result, err = catalog.configureQuestionnaireTx(ctx, tx, c.ActorID, c.InstanceID, c.Configuration)
	if err != nil {
		return result, err
	}
	if err = writeOperationAndAudit(ctx, tx, catalog.tenantID, c.ActorID, c.IdentityLinkID, c.OperationID, "questionnaire.configure", digest, result, c.InstanceID, result.Version, c.RequestID, catalog.now().UTC()); err != nil {
		return result, err
	}
	return result, tx.Commit()
}
func (catalog *Catalog) configureQuestionnaireTx(ctx context.Context, tx *activityWriteTransaction, actor, instance uuid.UUID, c admin.QuestionnaireConfiguration) (admin.QuestionnaireSettings, error) {
	var series uuid.UUID
	if err := tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, catalog.tenantID, instance).Scan(&series); err != nil {
		return admin.QuestionnaireSettings{}, admin.ErrTargetNotFound
	}
	var active string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM xiangwan_activity_series WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, catalog.tenantID, series).Scan(&active); err != nil || (active != "active" && active != "draft") {
		return admin.QuestionnaireSettings{}, admin.ErrVersionConflict
	}
	rows, err := tx.QueryContext(ctx, `SELECT id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND series_id=$2 AND status IN ('draft','pending_publish','published') AND ($3='series' OR id=$4) ORDER BY id FOR UPDATE`, catalog.tenantID, series, c.Scope, instance)
	if err != nil {
		return admin.QuestionnaireSettings{}, err
	}
	ids := []uuid.UUID{}
	found := false
	for rows.Next() {
		var id uuid.UUID
		if err = rows.Scan(&id); err != nil {
			_ = rows.Close()
			return admin.QuestionnaireSettings{}, err
		}
		ids = append(ids, id)
		found = found || id == instance
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return admin.QuestionnaireSettings{}, err
	}
	if !found {
		return admin.QuestionnaireSettings{}, admin.ErrVersionConflict
	}
	before, err := readQuestionnaireSettings(ctx, tx, catalog.tenantID, instance)
	if err != nil {
		return before, err
	}
	if before.Version != c.ExpectedVersion || c.Scope == "series" && before.SeriesVersion != c.ExpectedSeriesVersion {
		return before, admin.ErrVersionConflict
	}
	if sameQuestionnaireConfiguration(before, c) {
		if c.Scope == "instance" {
			return before, nil
		}
		// An inherited assignment can lag behind its series. Only preserve it when
		// it still points to the current default, including an empty disabled one.
		var currentDefault bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS (
 SELECT 1 FROM xiangwan_instance_questionnaires AS assignment
 JOIN xiangwan_series_questionnaire_defaults AS defaults
   ON defaults.tenant_id=assignment.tenant_id
  AND defaults.series_id=$3 AND defaults.version=$5
 WHERE assignment.tenant_id=$1 AND assignment.instance_id=$2 AND assignment.assignment_version=$4
   AND assignment.enabled=defaults.enabled
   AND assignment.series_definition_id IS NOT DISTINCT FROM
       COALESCE(defaults.questionnaire_version_id,defaults.retained_questionnaire_version_id)
)`, catalog.tenantID, instance, series, before.Version, before.SeriesVersion).Scan(&currentDefault)
		if err != nil || currentDefault {
			return before, err
		}
	}
	m := questionnaireAssignmentMetadata{Enabled: c.Enabled, Scope: c.Scope}
	var definition uuid.UUID
	if len(c.Fields) > 0 {
		q, err := catalog.publishQuestionnaireVersion(ctx, tx, admin.PublishInstanceQuestionnaireCommand{ActorID: actor, InstanceID: instance, PrivacyPurpose: c.PrivacyPurpose, PrivacyPolicyVersion: c.PrivacyPolicyVersion, Fields: c.Fields}, &m)
		if err != nil {
			return before, err
		}
		definition = q.QuestionnaireVersionID
	} else {
		if err = catalog.appendQuestionnaireAssignment(ctx, tx, instance, actor, definition, m); err != nil {
			return before, err
		}
	}
	if c.Scope == "series" {
		var public any
		if c.Enabled {
			public = definition
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_series_questionnaire_defaults(tenant_id,series_id,version,enabled,source_instance_id,questionnaire_version_id,retained_questionnaire_version_id,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, catalog.tenantID, series, before.SeriesVersion+1, c.Enabled, instance, public, uuid.NullUUID{UUID: definition, Valid: definition != uuid.Nil}, actor, catalog.now().UTC()); err != nil {
			return before, err
		}
		for _, id := range ids {
			if id == instance {
				continue
			}
			existing, err := readQuestionnaireSettings(ctx, tx, catalog.tenantID, id)
			if err != nil {
				return before, err
			}
			if existing.Version > 0 && existing.Scope == "instance" {
				continue
			}
			if err = catalog.inheritSeriesQuestionnaire(ctx, tx, actor, id, series); err != nil {
				return before, err
			}
		}
	}
	return readQuestionnaireSettings(ctx, tx, catalog.tenantID, instance)
}
func (catalog *Catalog) inheritSeriesQuestionnaire(ctx context.Context, tx *activityWriteTransaction, actor, instance, series uuid.UUID) error {
	defaults, err := readSeriesQuestionnaireDefaults(ctx, tx, catalog.tenantID, series)
	if err != nil || defaults.SeriesVersion == 0 {
		return err
	}
	m := questionnaireAssignmentMetadata{Enabled: defaults.Enabled, Scope: "series"}
	if defaults.Questionnaire == nil {
		return catalog.appendQuestionnaireAssignment(ctx, tx, instance, actor, uuid.Nil, m)
	}
	q := defaults.Questionnaire
	m.SeriesDefinitionID = &q.QuestionnaireVersionID
	_, err = catalog.publishQuestionnaireVersion(ctx, tx, admin.PublishInstanceQuestionnaireCommand{ActorID: actor, InstanceID: instance, PrivacyPurpose: q.PrivacyPurpose, PrivacyPolicyVersion: q.PrivacyPolicyVersion, Fields: q.Fields}, &m)
	return err
}
