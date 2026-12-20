package xiangwanapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	"github.com/google/uuid"
)

type userHistoryCatalogStub struct {
	leaderCatalogStub
	history func(admin.Principal, uuid.UUID, admin.UserActivityFilter, int, int) (admin.UserActivityPage, error)
	coupons func(admin.Principal, uuid.UUID, coupon.MyCouponState, string, int) (admin.ConsumerUserCouponPage, error)
}

func (stub userHistoryCatalogStub) ListConsumerUserActivities(_ context.Context, actor admin.Principal, user uuid.UUID, filter admin.UserActivityFilter, page, size int) (admin.UserActivityPage, error) {
	return stub.history(actor, user, filter, page, size)
}
func (stub userHistoryCatalogStub) ListConsumerUserCoupons(_ context.Context, actor admin.Principal, user uuid.UUID, state coupon.MyCouponState, cursor string, limit int) (admin.ConsumerUserCouponPage, error) {
	return stub.coupons(actor, user, state, cursor, limit)
}

func TestConsumerUserHistoryFiltersRemainPrincipalBound(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	user := uuid.New()
	calls := 0
	stub := userHistoryCatalogStub{history: func(actor admin.Principal, target uuid.UUID, filter admin.UserActivityFilter, page, size int) (admin.UserActivityPage, error) {
		calls++
		if actor.PrincipalID != principal.PrincipalID || actor.IdentityLinkID != principal.IdentityLinkID || target != user || filter != (admin.UserActivityFilter{Kind: "identity", Status: "active", Role: "host"}) || page != 2 || size != 10 {
			t.Fatalf("unexpected history scope: %+v %+v %d %d", actor, filter, page, size)
		}
		return admin.UserActivityPage{User: admin.ConsumerUser{ID: user}, Items: []admin.UserActivity{}, Page: page, PageSize: size, Summary: admin.UserActivitySummary{ConfirmedRegistrations: 3, CurrentRoles: []admin.UserActivityRoleCount{{Role: "host", Count: 2}}}}, nil
	}}
	base := "/api/v1/xiangwan/admin/users/" + user.String() + "/activities"
	for _, query := range []string{"?kind=registration&status=active", "?role=invented", "?kind=identity&role=host&role=speaker", "?principal_id=" + uuid.NewString(), "?status= active"} {
		req := httptest.NewRequest(http.MethodGet, strings.ReplaceAll(base+query, " ", "%20"), nil)
		if got := serveAdminCatalog(stub, &principal, req); got.Code != http.StatusBadRequest {
			t.Fatalf("invalid %q status=%d", query, got.Code)
		}
	}
	if calls != 0 {
		t.Fatal("invalid query reached catalog")
	}
	got := serveAdminCatalog(stub, &principal, httptest.NewRequest(http.MethodGet, base+"?kind=identity&status=active&role=host&page=2&page_size=10", nil))
	if got.Code != http.StatusOK || calls != 1 || got.Header().Get("Cache-Control") != "no-store" || !strings.Contains(got.Body.String(), `"confirmed_registrations":3`) {
		t.Fatalf("filtered read: %d %s", got.Code, got.Body.String())
	}
}

func TestConsumerUserCouponHTTPRejectsScopeOverrides(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	user := uuid.New()
	calls := 0
	stub := userHistoryCatalogStub{coupons: func(actor admin.Principal, target uuid.UUID, state coupon.MyCouponState, cursor string, limit int) (admin.ConsumerUserCouponPage, error) {
		calls++
		if actor.PrincipalID != principal.PrincipalID || actor.IdentityLinkID != principal.IdentityLinkID || target != user || state != coupon.MyCouponStateAvailable || cursor != "" || limit != 20 {
			t.Fatal("wrong coupon read scope")
		}
		return admin.ConsumerUserCouponPage{UserID: user, Items: []admin.ConsumerUserCoupon{}}, nil
	}}
	base := "/api/v1/xiangwan/admin/users/" + user.String() + "/coupons"
	for _, query := range []string{"?tenant_id=" + uuid.NewString(), "?state=other", "?state=all&state=available", "?limit=01", "?limit=101"} {
		if got := serveAdminCatalog(stub, &principal, httptest.NewRequest(http.MethodGet, base+query, nil)); got.Code != http.StatusBadRequest {
			t.Fatalf("invalid %q status=%d", query, got.Code)
		}
	}
	if calls != 0 {
		t.Fatal("invalid coupon query reached catalog")
	}
	got := serveAdminCatalog(stub, &principal, httptest.NewRequest(http.MethodGet, base, nil))
	if got.Code != http.StatusOK || calls != 1 || got.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("coupon read: %d %s", got.Code, got.Body.String())
	}
}
