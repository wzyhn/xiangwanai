package postgres

import (
	"errors"
	"testing"
	"time"

	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
)

func TestAdminOrderCursorBindsTenantStatusAndSnapshot(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 123456789, time.UTC)
	tenantID := uuid.New()
	filter, asOf, cursor, err := normalizeAdminOrderFilter(
		tenantID, xiangwanadmin.OrderListFilter{}, now,
	)
	if err != nil || filter.Status != "all" ||
		filter.Limit != xiangwanadmin.DefaultOrderListLimit || cursor != nil ||
		!asOf.Equal(now.Truncate(time.Microsecond)) {
		t.Fatalf("default Order filter = %+v, %s, %+v, %v", filter, asOf, cursor, err)
	}
	token, err := encodeAdminOrderCursor(adminOrderCursor{
		Version: 1, TenantID: tenantID, Status: "paid_confirmed", AsOf: asOf,
		CreatedAt: asOf.Add(-time.Minute), OrderID: uuid.New(),
	})
	if err != nil {
		t.Fatal(err)
	}
	valid := xiangwanadmin.OrderListFilter{Status: "paid_confirmed", Limit: 10, Cursor: token}
	_, nextAsOf, decoded, err := normalizeAdminOrderFilter(tenantID, valid, now)
	if err != nil || decoded == nil || !nextAsOf.Equal(asOf) {
		t.Fatalf("valid Order cursor = %s, %+v, %v", nextAsOf, decoded, err)
	}
	for name, candidate := range map[string]struct {
		tenant uuid.UUID
		filter xiangwanadmin.OrderListFilter
		now    time.Time
	}{
		"other tenant":     {uuid.New(), valid, now},
		"other status":     {tenantID, xiangwanadmin.OrderListFilter{Status: "pending", Cursor: token}, now},
		"future snapshot":  {tenantID, valid, now.Add(-2 * time.Minute)},
		"malformed cursor": {tenantID, xiangwanadmin.OrderListFilter{Cursor: "malformed"}, now},
		"unknown status":   {tenantID, xiangwanadmin.OrderListFilter{Status: "refunded"}, now},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, _, err := normalizeAdminOrderFilter(candidate.tenant, candidate.filter, candidate.now)
			if !errors.Is(err, xiangwanadmin.ErrInvalidCatalogRequest) {
				t.Fatalf("normalizeAdminOrderFilter() error = %v", err)
			}
		})
	}
}

func TestAdminOrderRevisionCursorRejectsMalformedSnapshots(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	for _, snapshot := range []string{"3:7", "", "x:7", "3:-1"} {
		token, err := encodeAdminOrderCursor(adminOrderCursor{Version: 2, TenantID: uuid.New(), Status: "all", AsOf: now, CreatedAt: now.Add(-time.Second), OrderID: uuid.New(), Snapshot: snapshot})
		if err != nil {
			t.Fatal(err)
		}
		decoded, err := decodeAdminOrderCursor(token)
		if snapshot == "3:7" {
			if err != nil || decoded.Snapshot != snapshot {
				t.Fatalf("valid snapshot: %+v %v", decoded, err)
			}
		} else if !errors.Is(err, xiangwanadmin.ErrInvalidCatalogRequest) {
			t.Fatalf("invalid snapshot accepted: %q %v", snapshot, err)
		}
	}
}

func TestAdminOrderFinancialCursorSeparatesLegacyAndRefundAwareRevisions(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	for _, tc := range []struct {
		version  int
		snapshot string
		valid    bool
	}{
		{1, "", true},
		{2, "3:7", true},
		{3, "3:7:2:4", true},
		{3, "0:0:0:0", true},
		{3, "3:7", false},
		{2, "3:7:2:4", false},
		{3, "3:7:2:-1", false},
		{3, "3:7:2:x", false},
		{4, "3:7:2:4", false},
	} {
		token, err := encodeAdminOrderCursor(adminOrderCursor{Version: tc.version, TenantID: uuid.New(), Status: "all", AsOf: now, CreatedAt: now.Add(-time.Second), OrderID: uuid.New(), Snapshot: tc.snapshot})
		if err != nil {
			t.Fatal(err)
		}
		_, err = decodeAdminOrderCursor(token)
		if tc.valid && err != nil || !tc.valid && !errors.Is(err, xiangwanadmin.ErrInvalidCatalogRequest) {
			t.Fatalf("version %d snapshot %q valid=%v: %v", tc.version, tc.snapshot, tc.valid, err)
		}
	}
}
