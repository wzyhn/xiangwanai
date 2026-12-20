package xiangwanapi

import (
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
)

// Only the consent-version guard is a customer conflict. Missing schema or
// privileges remain operational faults and must never masquerade as consent.
func isCurrentPolicyConflict(err error) bool {
	var pgError *pgconn.PgError
	return errors.As(err, &pgError) && pgError.Code == "23514" &&
		pgError.Message == "Published policy changed; obtain new consent"
}
