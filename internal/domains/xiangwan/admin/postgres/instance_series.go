package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
)

// changeDraftSeries participates in the caller's operation receipt/audit
// transaction. It never rewrites published hierarchy or append-only lineage.
func (catalog *Catalog) changeDraftSeries(ctx context.Context, tx *activityWriteTransaction, c admin.UpdateInstanceCommand, digest string) (bool, error) {
	if c.SeriesID == nil {
		return false, nil
	}
	var source uuid.UUID
	if err := tx.QueryRowContext(ctx, `SELECT series_id FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2`, catalog.tenantID, c.InstanceID).Scan(&source); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, admin.ErrTargetNotFound
		}
		return false, err
	}
	// Same order as publication: Series before Instance. Stable ordering also
	// prevents opposite-direction moves from holding each other's parent lock.
	rows, err := tx.QueryContext(ctx, `SELECT id,status,activity_type,version FROM xiangwan_activity_series WHERE tenant_id=$1 AND id IN ($2,$3) ORDER BY id FOR UPDATE`, catalog.tenantID, source, *c.SeriesID)
	if err != nil {
		return false, err
	}
	found := false
	var targetType sql.NullString
	var targetStatus string
	var targetVersion int64
	for rows.Next() {
		var id uuid.UUID
		var status string
		var typ sql.NullString
		var version int64
		if err = rows.Scan(&id, &status, &typ, &version); err != nil {
			rows.Close()
			return false, err
		}
		if id == *c.SeriesID {
			found = true
			targetType = typ
			targetStatus = status
			targetVersion = version
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return false, err
	}
	if !found {
		return false, admin.ErrTargetNotFound
	}
	if targetVersion != c.ExpectedSeriesVersion {
		return false, admin.ErrVersionConflict
	}
	if targetStatus == "archived" || !targetType.Valid || !validActivityType(activity.ActivityType(targetType.String)) {
		return false, admin.ErrInvalidCatalogRequest
	}
	var current uuid.UUID
	var status string
	var version, revision, publication int64
	err = tx.QueryRowContext(ctx, `SELECT series_id,status,version,presentation_revision,publication_version FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, catalog.tenantID, c.InstanceID).Scan(&current, &status, &version, &revision, &publication)
	if err != nil {
		return false, err
	}
	if current != source || version != c.ExpectedInstanceVersion || revision != c.ExpectedPresentationRevision {
		return false, admin.ErrVersionConflict
	}
	if source == *c.SeriesID {
		return false, nil
	}
	if status != "draft" || publication != 0 {
		return false, admin.ErrInstanceSeriesLocked
	}
	var pinned bool
	err = tx.QueryRowContext(ctx, `SELECT
 EXISTS(SELECT 1 FROM xiangwan_activity_sessions WHERE tenant_id=$1 AND instance_id=$2 AND status<>'draft') OR
 EXISTS(SELECT 1 FROM xiangwan_activity_instance_copies WHERE tenant_id=$1 AND (instance_id=$2 OR source_instance_id=$2)) OR
 EXISTS(SELECT 1 FROM xiangwan_instance_role_bindings WHERE tenant_id=$1 AND instance_id=$2) OR
 EXISTS(SELECT 1 FROM xiangwan_resource_relations WHERE tenant_id=$1 AND instance_id=$2) OR
 EXISTS(SELECT 1 FROM xiangwan_registrations WHERE tenant_id=$1 AND instance_id=$2) OR
 EXISTS(SELECT 1 FROM xiangwan_questionnaire_responses WHERE tenant_id=$1 AND instance_id=$2) OR
 EXISTS(SELECT 1 FROM xiangwan_publication_events WHERE tenant_id=$1 AND instance_id=$2)`, catalog.tenantID, c.InstanceID).Scan(&pinned)
	if err != nil {
		return false, err
	}
	if pinned {
		return false, admin.ErrInstanceSeriesLocked
	}
	var issue int
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(issue_no),0)+1 FROM xiangwan_activity_instances WHERE tenant_id=$1 AND series_id=$2`, catalog.tenantID, *c.SeriesID).Scan(&issue); err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_instances SET series_id=$3,activity_type=$4,issue_no=$5,version=version+1,updated_at=$6 WHERE tenant_id=$1 AND id=$2`, catalog.tenantID, c.InstanceID, *c.SeriesID, targetType.String, issue, catalog.now().UTC()); err != nil {
		return false, fmt.Errorf("change draft series: %w", err)
	}
	if _, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_series SET version=version+1,updated_at=$4 WHERE tenant_id=$1 AND id IN ($2,$3)`, catalog.tenantID, source, *c.SeriesID, catalog.now().UTC()); err != nil {
		return false, err
	}
	// Keep this period's existing questions without propagating edits back to
	// its previous Series. Definitions and earlier assignments stay immutable.
	if catalog.scopedQuestionnaires {
		settings, e := readQuestionnaireSettings(ctx, tx, catalog.tenantID, c.InstanceID)
		if e != nil {
			return false, e
		}
		if settings.Version > 0 && settings.Scope == "series" {
			definition := uuid.Nil
			if settings.Questionnaire != nil {
				definition = settings.Questionnaire.QuestionnaireVersionID
			}
			if e = catalog.appendQuestionnaireAssignment(ctx, tx, c.InstanceID, c.ActorID, definition, questionnaireAssignmentMetadata{Enabled: settings.Enabled, Scope: "instance"}); e != nil {
				return false, e
			}
		}
	}
	if catalog.managedReviews {
		// Clear the old-Series selection with a new event, never by deleting history.
		_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_instance_review_selections(tenant_id,instance_id,version,selected_instance_id,operation_id,request_digest,created_by,created_at)
 SELECT $1,$2,COALESCE(MAX(version),0)+1,NULL,$3,$4,$5,$6 FROM xiangwan_instance_review_selections WHERE tenant_id=$1 AND instance_id=$2`, catalog.tenantID, c.InstanceID, c.OperationID, digest, c.ActorID, catalog.now().UTC())
		if err != nil {
			return false, err
		}
	}
	return true, nil
}
