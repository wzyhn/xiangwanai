package bookingpostgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/google/uuid"
)

var (
	ErrRegistrationPreviewConflict          = errors.New("registration preparation changed")
	ErrRegistrationPreviewCouponUnavailable = fmt.Errorf("registration coupon unavailable: %w", ErrRegistrationPreviewConflict)
)

type RegistrationPreviewRequest struct {
	PublicationVersion int64      `json:"instance_publication_version"`
	PriceCents         int64      `json:"price_cents"`
	QuestionnaireID    *uuid.UUID `json:"questionnaire_version_id"`
	CouponID           *uuid.UUID `json:"coupon_id,omitempty"`
	PrivacyVersion     string     `json:"privacy_policy_version"`
	ContactVersion     string     `json:"contact_policy_version"`
}

type RegistrationPreview struct {
	SessionID          uuid.UUID  `json:"session_id"`
	PublicationVersion int64      `json:"instance_publication_version"`
	QuestionnaireID    *uuid.UUID `json:"questionnaire_version_id"`
	CouponID           *uuid.UUID `json:"coupon_id"`
	OriginalPriceCents int64      `json:"original_price_cents"`
	DiscountCents      int64      `json:"discount_cents"`
	PayableCents       int64      `json:"payable_cents"`
	Currency           string     `json:"currency"`
	QuotedAt           time.Time  `json:"quoted_at"`
	ExpiresAt          time.Time  `json:"expires_at"`
}

type RegistrationPreviewReader struct {
	db                 *sql.DB
	tenant, generation uuid.UUID
	privacy, contact   string
	enabled, paid      bool
}

func NewRegistrationPreviewReader(db *sql.DB, tenant, generation uuid.UUID, privacy, contact string, enabled, paid bool) *RegistrationPreviewReader {
	return &RegistrationPreviewReader{db, tenant, generation, privacy, contact, enabled, paid}
}

// Preview reads one repeatable snapshot. It reserves no capacity, Coupon or Order.
// The existing registration writer still rechecks every fact under aggregate locks.
func (r *RegistrationPreviewReader) Preview(ctx context.Context, principal, session uuid.UUID, request RegistrationPreviewRequest) (RegistrationPreview, error) {
	conflict := ErrRegistrationPreviewConflict
	if r == nil || r.db == nil || ctx == nil || principal == uuid.Nil || session == uuid.Nil || !r.enabled || activity.CurrentPolicyVersion(ctx, "privacy", r.privacy) == "" || activity.CurrentPolicyVersion(ctx, "manual_contact", r.contact) == "" || request.PublicationVersion < 1 || request.PriceCents < 0 || request.PrivacyVersion != activity.CurrentPolicyVersion(ctx, "privacy", r.privacy) || request.ContactVersion != activity.CurrentPolicyVersion(ctx, "manual_contact", r.contact) {
		return RegistrationPreview{}, conflict
	}
	tx, err := r.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return RegistrationPreview{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var live bool
	err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_runtime_generations WHERE singleton_id=1 AND scope_key='wq-xiangwan' AND tenant_id=$1 AND active_generation_id=$2 AND write_epoch>0 AND bootstrap_completed_at IS NOT NULL`, r.tenant, r.generation).Scan(&live)
	if errors.Is(err, sql.ErrNoRows) {
		return RegistrationPreview{}, conflict
	}
	if err != nil {
		return RegistrationPreview{}, err
	}
	err = tx.QueryRowContext(ctx, `SELECT true FROM xiangwan_registration_contact_defaults contact JOIN principals p ON p.id=contact.principal_id WHERE contact.tenant_id=$1 AND contact.principal_id=$2 AND p.status='active' AND p.deleted_at IS NULL AND length(trim(p.nickname))>0 AND contact.phone_e164<>'' AND contact.privacy_policy_version=$3 AND contact.contact_policy_version=$4 AND NOT EXISTS(SELECT 1 FROM xiangwan_data_rights_cases d WHERE d.tenant_id=$1 AND d.principal_id=$2 AND d.request_type='deletion' AND d.request_scope IN ('all_xiangwan_data','activity_participation') AND d.status<>'rejected')`, r.tenant, principal, activity.CurrentPolicyVersion(ctx, "privacy", r.privacy), activity.CurrentPolicyVersion(ctx, "manual_contact", r.contact)).Scan(&live)
	if errors.Is(err, sql.ErrNoRows) {
		return RegistrationPreview{}, conflict
	}
	if err != nil {
		return RegistrationPreview{}, err
	}
	var series uuid.UUID
	var kind activity.ActivityType
	result := RegistrationPreview{SessionID: session, QuestionnaireID: request.QuestionnaireID, CouponID: request.CouponID, Currency: "CNY"}
	err = tx.QueryRowContext(ctx, `SELECT i.series_id,i.activity_type,i.publication_version,s.price_cents,now() FROM xiangwan_activity_sessions s JOIN xiangwan_activity_instances i ON i.tenant_id=s.tenant_id AND i.id=s.instance_id JOIN xiangwan_activity_series series ON series.tenant_id=i.tenant_id AND series.id=i.series_id JOIN xiangwan_brand_profiles brand ON brand.tenant_id=i.tenant_id WHERE s.tenant_id=$1 AND s.id=$2 AND s.status='published' AND i.status='published' AND series.status='active' AND series.current_public_instance_id=i.id AND brand.lifecycle_status='active' AND s.registration_start_at<=now() AND s.registration_end_at>now() AND s.session_end_at>now() AND s.confirmed_registration_count+s.active_hold_count<s.capacity AND NOT EXISTS(SELECT 1 FROM xiangwan_registrations reg WHERE reg.tenant_id=s.tenant_id AND reg.session_id=s.id AND reg.principal_id=$3 AND reg.participation_status IN ('pending_payment','confirmed'))`, r.tenant, session, principal).Scan(&series, &kind, &result.PublicationVersion, &result.OriginalPriceCents, &result.QuotedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return RegistrationPreview{}, conflict
	}
	if err != nil {
		return RegistrationPreview{}, err
	}
	if result.PublicationVersion != request.PublicationVersion || result.OriginalPriceCents != request.PriceCents || (result.OriginalPriceCents > 0 && !r.paid) {
		return RegistrationPreview{}, conflict
	}
	repo := activitypostgres.NewRepository(tx)
	repo.EnableQuestionnairePreparation()
	q, err := repo.ReadSessionQuestionnaire(ctx, r.tenant, session)
	if errors.Is(err, activity.ErrQuestionnaireUnavailable) {
		if request.QuestionnaireID != nil {
			return RegistrationPreview{}, conflict
		}
	} else if err != nil {
		return RegistrationPreview{}, err
	} else {
		if request.QuestionnaireID == nil || q.QuestionnaireVersionID != *request.QuestionnaireID {
			return RegistrationPreview{}, conflict
		}
		answers, readErr := repo.ReadQuestionnairePrefill(ctx, r.tenant, principal, q)
		if readErr != nil {
			return RegistrationPreview{}, readErr
		}
		if len(answers) != len(q.Fields) {
			return RegistrationPreview{}, conflict
		}
		if _, err = activity.NormalizeQuestionnaireAnswers(q, answers); err != nil {
			return RegistrationPreview{}, conflict
		}
	}
	if request.CouponID != nil {
		ledger, readErr := couponpostgres.NewRepository(tx).ReadLedger(ctx, r.tenant, principal, *request.CouponID)
		if errors.Is(readErr, couponpostgres.ErrCouponNotFound) {
			return RegistrationPreview{}, ErrRegistrationPreviewCouponUnavailable
		}
		if readErr != nil {
			return RegistrationPreview{}, readErr
		}
		result.DiscountCents, err = coupon.PreviewDiscount(ledger.Instrument, ledger.Entries, series, kind, result.OriginalPriceCents, result.QuotedAt)
		if err != nil {
			return RegistrationPreview{}, ErrRegistrationPreviewCouponUnavailable
		}
	}
	result.PayableCents = result.OriginalPriceCents - result.DiscountCents
	result.ExpiresAt = result.QuotedAt.Add(time.Minute)
	if err = tx.Commit(); err != nil {
		return RegistrationPreview{}, err
	}
	return result, nil
}
