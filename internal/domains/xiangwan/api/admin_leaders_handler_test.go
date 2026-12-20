package xiangwanapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
)

type leaderCatalogStub struct {
	admin.Catalog
	admin.InstanceLeaderCatalog
	search func(string) (admin.ConsumerUserPage, error)
	save   func(admin.SaveInstanceLeadersCommand) (admin.InstanceLeaders, error)
}

type userOverviewCatalogStub struct {
	leaderCatalogStub
	overview func(admin.Principal, string, int, int) (admin.ConsumerUserPage, error)
}

func (stub userOverviewCatalogStub) SearchConsumerUserOverview(_ context.Context, principal admin.Principal, query string, page, size int) (admin.ConsumerUserPage, error) {
	return stub.overview(principal, query, page, size)
}

func (stub leaderCatalogStub) SearchConsumerUsers(_ context.Context, _ admin.Principal, query string, _, _ int) (admin.ConsumerUserPage, error) {
	return stub.search(query)
}
func (stub leaderCatalogStub) SaveInstanceLeaders(_ context.Context, command admin.SaveInstanceLeadersCommand) (admin.InstanceLeaders, error) {
	return stub.save(command)
}

func TestInstanceLeaderHTTPRejectsPrivateAndIdentityOverrides(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	id := uuid.New()
	for _, body := range []string{
		`{"expected_version":0}`, `{"expected_version":0,"items":null}`,
		`{"expected_version":0,"items":[],"phone":"13800001234"}`,
		`{"expected_version":0,"items":[{"user_id":"` + id.String() + `","role":"host","description":"","tags":[],"nickname":"override"}]}`,
	} {
		stub := leaderCatalogStub{save: func(admin.SaveInstanceLeadersCommand) (admin.InstanceLeaders, error) {
			t.Fatal("invalid body reached writer")
			return admin.InstanceLeaders{}, nil
		}}
		req := httptest.NewRequest(http.MethodPut, "/api/v1/xiangwan/admin/instances/"+id.String()+"/leaders", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", uuid.NewString())
		got := serveAdminCatalog(stub, &principal, req)
		if got.Code != http.StatusBadRequest {
			t.Fatalf("status=%d body=%s", got.Code, got.Body.String())
		}
	}
	stub := leaderCatalogStub{search: func(query string) (admin.ConsumerUserPage, error) {
		if query != "13800001234" {
			t.Fatalf("query=%q", query)
		}
		return admin.ConsumerUserPage{Items: []admin.ConsumerUser{{ID: id, Nickname: "小禾", PhoneMasked: "+86****1234", Tags: []string{}}}}, nil
	}}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/xiangwan/admin/users/search", strings.NewReader(`{"query":"13800001234","page":1,"page_size":20}`))
	req.Header.Set("Content-Type", "application/json")
	got := serveAdminCatalog(stub, &principal, req)
	if got.Code != http.StatusOK || got.Header().Get("Cache-Control") != "no-store" || strings.Contains(got.Body.String(), "13800001234") {
		t.Fatalf("safe search: %d %s", got.Code, got.Body.String())
	}
}

func TestConsumerUserOverviewOptInKeepsOrdinarySearchCompatible(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	user := admin.ConsumerUser{ID: uuid.New(), Nickname: "小禾", PhoneMasked: "+86****1234", Tags: []string{}}
	ordinaryReads, overviewReads := 0, 0
	stub := userOverviewCatalogStub{
		leaderCatalogStub: leaderCatalogStub{search: func(query string) (admin.ConsumerUserPage, error) {
			ordinaryReads++
			return admin.ConsumerUserPage{Items: []admin.ConsumerUser{user}}, nil
		}},
		overview: func(actor admin.Principal, query string, page, size int) (admin.ConsumerUserPage, error) {
			overviewReads++
			if actor.PrincipalID != principal.PrincipalID || actor.IdentityLinkID != principal.IdentityLinkID ||
				query != "13800001234" || page != 2 || size != 20 {
				t.Fatalf("wrong overview search scope: actor=%+v page=%d size=%d", actor, page, size)
			}
			item := user
			item.ActivitySummary = &admin.ConsumerUserActivityOverview{
				ConfirmedRegistrations: 4,
				LatestAttendedActivity: "已签到圆桌",
				Roles: []admin.ConsumerUserOverviewRole{
					{Label: "主持人", Current: true},
					{Label: "分享嘉宾"},
				},
				AdditionalRoleCount: 1,
			}
			return admin.ConsumerUserPage{Items: []admin.ConsumerUser{item}, Page: page, PageSize: size, Total: 21}, nil
		},
	}
	const path = "/api/v1/xiangwan/admin/users/search"
	const body = `{"query":"13800001234","page":2,"page_size":20}`
	search := func(path, body string, values ...string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for _, value := range values {
			req.Header.Add("X-Xiangwan-User-Overview", value)
		}
		return serveAdminCatalog(stub, &principal, req)
	}

	got := search(path, body)
	if got.Code != http.StatusOK || strings.Contains(got.Body.String(), "activity_summary") || ordinaryReads != 1 {
		t.Fatalf("ordinary picker search: %d %s", got.Code, got.Body.String())
	}
	got = search(path, body, "1")
	text := got.Body.String()
	if got.Code != http.StatusOK || got.Header().Get("Cache-Control") != "no-store" ||
		overviewReads != 1 || !strings.Contains(text, `"confirmed_registrations":4`) ||
		!strings.Contains(text, `"latest_attended_activity":"已签到圆桌"`) ||
		!strings.Contains(text, `"label":"主持人","current":true`) ||
		!strings.Contains(text, `"label":"分享嘉宾","current":false`) ||
		strings.Contains(text, "13800001234") || strings.Contains(text, "role_code") {
		t.Fatalf("overview projection: %d %s", got.Code, text)
	}
	for _, got := range []*httptest.ResponseRecorder{
		search(path, body, "2"),
		search(path, body, "1", "1"),
		search(path+"?tenant_id="+uuid.NewString(), body, "1"),
		search(path, `{"query":"","page":2,"page_size":20,"role_id":"bypass"}`, "1"),
	} {
		if got.Code != http.StatusBadRequest {
			t.Fatalf("invalid scope or preference: %d %s", got.Code, got.Body.String())
		}
	}
	if ordinaryReads != 1 || overviewReads != 1 {
		t.Fatal("invalid request reached the catalog")
	}
}
