package activitypostgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"time"
)

var ErrReviewTargetNotEnded = errors.New("review target is not ended")

// CompleteEndedReviewTarget is a transaction-bound activity-owner seam. Caller
// holds the live runtime/identity/grant fences; no registration facts are edited.
func CompleteEndedReviewTarget(ctx context.Context, tx *sql.Tx, tenant, instance uuid.UUID, expected int64, at time.Time) (int64, error) {
	var status string
	var version int64
	if err := tx.QueryRowContext(ctx, `SELECT status,version FROM xiangwan_activity_instances WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, tenant, instance).Scan(&status, &version); err != nil {
		return 0, err
	}
	if version != expected {
		return 0, ErrReviewTargetNotEnded
	}
	if status == "completed" || status == "archived" {
		return version, nil
	}
	if status != "published" {
		return 0, ErrReviewTargetNotEnded
	}
	rows, err := tx.QueryContext(ctx, `SELECT status,session_end_at FROM xiangwan_activity_sessions WHERE tenant_id=$1 AND instance_id=$2 ORDER BY id FOR UPDATE`, tenant, instance)
	if err != nil {
		return 0, err
	}
	facts := []activity.SessionTerminalFact{}
	for rows.Next() {
		var s string
		var end sql.NullTime
		if err = rows.Scan(&s, &end); err != nil {
			_ = rows.Close()
			return 0, err
		}
		f := activity.SessionTerminalFactNonTerminal
		switch s {
		case "cancelled":
			f = activity.SessionTerminalFactCancelled
		case "ended", "archived":
			f = activity.SessionTerminalFactEnded
		case "published":
			if end.Valid && !end.Time.After(at) {
				f = activity.SessionTerminalFactEnded
			}
		}
		facts = append(facts, f)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return 0, err
	}
	decision, err := activity.DecideInstanceClosure(facts)
	if err != nil || decision.Closure != activity.InstanceClosureCompleted {
		return 0, ErrReviewTargetNotEnded
	}
	if _, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_sessions SET status='ended',version=version+1,updated_at=$3 WHERE tenant_id=$1 AND instance_id=$2 AND status='published' AND session_end_at<=$3`, tenant, instance, at); err != nil {
		return 0, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE xiangwan_activity_instances SET status='completed',completed_at=$3,version=version+1,updated_at=$3 WHERE tenant_id=$1 AND id=$2`, tenant, instance, at); err != nil {
		return 0, err
	}
	return version + 1, nil
}
