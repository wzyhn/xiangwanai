package xiangwanapi

import (
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5/pgconn"
	"testing"
)

func TestPolicyConflictDoesNotHideDeploymentFaults(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want bool
	}{
		{fmt.Errorf("commit: %w", &pgconn.PgError{Code: "23514", Message: "Published policy changed; obtain new consent"}), true},
		{&pgconn.PgError{Code: "23514", Message: "Xiangwan policy fence is not initialized"}, false},
		{&pgconn.PgError{Code: "42501", Message: "Published policy changed; obtain new consent"}, false},
		{errors.New("Published policy changed; obtain new consent"), false},
	} {
		if got := isCurrentPolicyConflict(tc.err); got != tc.want {
			t.Fatalf("conflict=%v, want %v: %v", got, tc.want, tc.err)
		}
	}
}
