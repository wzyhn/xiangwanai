package xiangwanapi

import (
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	peoplepostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"context"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type hostWithdrawalFake struct {
	fakeHostApplicationSubmissionApplication
	owner, id   uuid.UUID
	version     int64
	withdrawals int
}

func (f *hostWithdrawalFake) Withdraw(_ context.Context, owner, id uuid.UUID, v int64) (peoplepostgres.HostApplicationResult, error) {
	f.owner = owner
	f.id = id
	f.version = v
	f.withdrawals++
	return peoplepostgres.HostApplicationResult{Application: people.HostApplication{ID: id, ApplicationStatus: people.HostApplicationStatusWithdrawn, Version: 2}}, nil
}
func TestHostWithdrawalUsesAuthenticatedOwnerAndRejectsInjectedFacts(t *testing.T) {
	gin.SetMode(gin.TestMode)
	f := &hostWithdrawalFake{}
	owner, id := uuid.New(), uuid.New()
	e := gin.New()
	NewHostApplicationSubmissionHandler(f, func(*gin.Context) (uuid.UUID, error) { return owner, nil }).RegisterRoutes(e.Group("/api/v1/xiangwan"))
	path := "/api/v1/xiangwan/me/host-applications/" + id.String() + "/withdrawal"
	for _, c := range []struct {
		body, key, query string
		status           int
	}{{`{"expected_version":1}`, "", "", 200}, {`{"expected_version":1,"principal_id":"other"}`, "", "", 400}, {`{"expected_version":1}`, uuid.NewString(), "", 400}, {`{"expected_version":1}`, "", "?principal_id=other", 400}, {`{"expected_version":1} {}`, "", "", 400}} {
		r := httptest.NewRequest(http.MethodPost, path+c.query, strings.NewReader(c.body))
		r.Header.Set("Content-Type", "application/json")
		if c.key != "" {
			r.Header.Set("Idempotency-Key", c.key)
		}
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		if w.Code != c.status {
			t.Fatalf("status %d body %s", w.Code, w.Body.String())
		}
		if c.status == 200 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("private response cached")
		}
	}
	if f.withdrawals != 1 || f.owner != owner || f.id != id || f.version != 1 {
		t.Fatal("untrusted withdrawal identity")
	}
}

type hostAdminFake struct {
	publish    xiangwanadmin.PublishHostRulesCommand
	receipt    xiangwanadmin.HostRuleVersion
	review     xiangwanadmin.ReviewHostApplicationCommand
	writes     int
	lookupErr  error
	publishErr error
}

func (*hostAdminFake) GetHostRules(context.Context, xiangwanadmin.Principal) (xiangwanadmin.HostRuleVersion, error) {
	return xiangwanadmin.HostRuleVersion{}, nil
}
func (*hostAdminFake) ListHostApplications(context.Context, xiangwanadmin.Principal, string, int, int) (xiangwanadmin.HostApplicationPage, error) {
	return xiangwanadmin.HostApplicationPage{}, nil
}
func (*hostAdminFake) GetHostApplication(context.Context, xiangwanadmin.Principal, uuid.UUID, string, string) (xiangwanadmin.HostApplicationDetail, error) {
	return xiangwanadmin.HostApplicationDetail{}, nil
}
func (f *hostAdminFake) LookupHostRulesReceipt(_ context.Context, c xiangwanadmin.PublishHostRulesCommand) (xiangwanadmin.HostRuleVersion, bool, error) {
	if f.lookupErr != nil {
		return xiangwanadmin.HostRuleVersion{}, false, f.lookupErr
	}
	if f.publish.ActorID != c.ActorID || f.publish.OperationID != c.OperationID {
		return xiangwanadmin.HostRuleVersion{}, false, nil
	}
	c.RequestID = f.publish.RequestID
	if f.publish != c {
		return xiangwanadmin.HostRuleVersion{}, false, xiangwanadmin.ErrOperationConflict
	}
	return f.receipt, true, nil
}
func (f *hostAdminFake) PublishHostRules(_ context.Context, c xiangwanadmin.PublishHostRulesCommand) (xiangwanadmin.HostRuleVersion, error) {
	if f.publishErr != nil {
		return xiangwanadmin.HostRuleVersion{}, f.publishErr
	}
	f.publish = c
	f.writes++
	f.receipt = c.Rules
	f.receipt.Version = c.ExpectedVersion + 1
	return f.receipt, nil
}
func (f *hostAdminFake) ReviewHostApplication(_ context.Context, c xiangwanadmin.ReviewHostApplicationCommand) (xiangwanadmin.HostApplicationItem, error) {
	f.review = c
	f.writes++
	return xiangwanadmin.HostApplicationItem{ID: c.ApplicationID, Status: c.Decision, Version: 2}, nil
}
func TestAdminHostReviewUsesTrustedActorAndStableOperation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	p := xiangwanAdminPrincipalForTest()
	f := &hostAdminFake{}
	h := NewAdminCatalogHandler(nil)
	h.hostApplications = f
	e := gin.New()
	e.Use(func(c *gin.Context) { c.Set(adminPrincipalContextKey, p) })
	h.RegisterRoutes(e.Group("/api/v1/xiangwan/admin"))
	id, op := uuid.New(), uuid.New()
	path := "/api/v1/xiangwan/admin/host-applications/" + id.String() + "/reviews"
	w := httptest.NewRecorder()
	e.ServeHTTP(w, adminCancellationRequest("POST", path, `{"expected_version":1,"decision":"approved","comment":"审核通过"}`, op.String()))
	if w.Code != 200 || f.review.ActorID != p.PrincipalID || f.review.IdentityLinkID != p.IdentityLinkID || f.review.OperationID != op || f.review.ApplicationID != id || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("review boundary %d", w.Code)
	}
	w = httptest.NewRecorder()
	e.ServeHTTP(w, adminCancellationRequest("POST", path, `{"expected_version":1,"decision":"approved","comment":"审核通过","reviewer_id":"other"}`, op.String()))
	if w.Code != 400 || f.writes != 1 {
		t.Fatal("untrusted reviewer accepted")
	}
}
func TestHostRuleRiskyTextNeverReachesPolicyWriter(t *testing.T) {
	gin.SetMode(gin.TestMode)
	p := xiangwanAdminPrincipalForTest()
	p.Grants = []xiangwanadmin.Grant{{Capability: xiangwanadmin.CapabilitySuperAdmin, ScopeType: xiangwanadmin.ScopeTenant}}
	f := &hostAdminFake{}
	h := NewAdminCatalogHandler(nil)
	h.hostApplications = f
	h.SetHostRulesModerator(func(_ context.Context, actor uuid.UUID, _ string) error {
		if actor != p.PrincipalID {
			t.Fatal("moderation identity was not derived from administrator session")
		}
		return errx.NewBadRequest("内容含违规信息")
	})
	e := gin.New()
	e.Use(func(c *gin.Context) { c.Set(adminPrincipalContextKey, p) })
	h.RegisterRoutes(e.Group("/api/v1/xiangwan/admin"))
	r := adminCancellationRequest("POST", "/api/v1/xiangwan/admin/host-rules", `{"expected_version":0,"application_cycle":"cycle-v1","policy_version":"host-v1","requirements":"要求","benefits":"支持","enabled":true,"reason":"客户确认"}`, uuid.NewString())
	w := httptest.NewRecorder()
	e.ServeHTTP(w, r)
	if w.Code != 400 || f.writes != 0 {
		t.Fatal("risky rule published")
	}
}

func TestHostRuleChecksCapabilityBeforeCallingModeration(t *testing.T) {
	gin.SetMode(gin.TestMode)
	p := xiangwanAdminPrincipalForTest()
	p.Grants = []xiangwanadmin.Grant{{Capability: xiangwanadmin.CapabilityActivityOperator, ScopeType: xiangwanadmin.ScopeTenant}}
	f := &hostAdminFake{}
	h := NewAdminCatalogHandler(nil)
	h.hostApplications = f
	calls := 0
	h.SetHostRulesModerator(func(context.Context, uuid.UUID, string) error { calls++; return nil })
	e := gin.New()
	e.Use(func(c *gin.Context) { c.Set(adminPrincipalContextKey, p) })
	h.RegisterRoutes(e.Group("/api/v1/xiangwan/admin"))
	w := httptest.NewRecorder()
	e.ServeHTTP(w, adminCancellationRequest("POST", "/api/v1/xiangwan/admin/host-rules", `{"expected_version":0,"application_cycle":"cycle-v1","policy_version":"host-v1","requirements":"要求","benefits":"支持","enabled":true,"reason":"客户确认"}`, uuid.NewString()))
	if w.Code != http.StatusForbidden || calls != 0 || f.writes != 0 {
		t.Fatalf("unauthorized request consumed moderation or wrote rules: %d/%d/%d", w.Code, calls, f.writes)
	}
}

func TestHostRuleBindingMessageReachesClientAndKeepsOldRules(t *testing.T) {
	gin.SetMode(gin.TestMode)
	p := xiangwanAdminPrincipalForTest()
	p.Grants = []xiangwanadmin.Grant{{Capability: xiangwanadmin.CapabilitySuperAdmin, ScopeType: xiangwanadmin.ScopeTenant}}
	f := &hostAdminFake{}
	h := NewAdminCatalogHandler(nil)
	h.hostApplications = f
	h.SetHostRulesModerator(func(context.Context, uuid.UUID, string) error {
		return errx.NewBadRequest(HostRulesIdentityCustomerMessage)
	})
	e := gin.New()
	e.Use(func(c *gin.Context) { c.Set(adminPrincipalContextKey, p) })
	h.RegisterRoutes(e.Group("/api/v1/xiangwan/admin"))
	w := httptest.NewRecorder()
	e.ServeHTTP(w, adminCancellationRequest("POST", "/api/v1/xiangwan/admin/host-rules", `{"expected_version":0,"application_cycle":"cycle-v1","policy_version":"host-v1","requirements":"要求","benefits":"支持","enabled":true,"reason":"客户确认"}`, uuid.NewString()))
	if w.Code != http.StatusBadRequest || f.writes != 0 || !strings.Contains(w.Body.String(), HostRulesIdentityCustomerMessage) {
		t.Fatalf("binding failure was hidden or published: %d %s", w.Code, w.Body.String())
	}
}

func TestHostRuleReceiptPrecedesModerationAndFinalWriteRechecks(t *testing.T) {
	gin.SetMode(gin.TestMode)
	p := xiangwanAdminPrincipalForTest()
	p.Grants = []xiangwanadmin.Grant{{Capability: xiangwanadmin.CapabilitySuperAdmin, ScopeType: xiangwanadmin.ScopeTenant}}
	f := &hostAdminFake{}
	h := NewAdminCatalogHandler(nil)
	h.hostApplications = f
	e := gin.New()
	e.Use(func(c *gin.Context) { c.Set(adminPrincipalContextKey, p) })
	h.RegisterRoutes(e.Group("/api/v1/xiangwan/admin"))

	const body = `{"expected_version":0,"application_cycle":"cycle-v1","policy_version":"host-v1","requirements":" 要求 ","benefits":"支持 ","enabled":true,"reason":"客户确认"}`
	post := func(key, payload string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		e.ServeHTTP(w, adminCancellationRequest("POST", "/api/v1/xiangwan/admin/host-rules", payload, key))
		return w
	}
	calls := 0
	h.SetHostRulesModerator(func(_ context.Context, actor uuid.UUID, text string) error {
		calls++
		if actor != p.PrincipalID || text != "要求\n支持" {
			t.Fatalf("moderation outside trusted normalized command: %v", actor)
		}
		return nil
	})
	key := uuid.NewString()
	first := post(key, body)
	if first.Code != http.StatusOK || f.writes != 1 || calls != 1 {
		t.Fatalf("initial publication = %d, moderation=%d writes=%d", first.Code, calls, f.writes)
	}
	for _, blocked := range []error{
		errx.NewBadRequest(HostRulesIdentityCustomerMessage),
		errx.New(errx.CodeXiangwanAdminUnavailable, "moderator unavailable"),
		nil,
	} {
		if blocked == nil {
			h.SetHostRulesModerator(nil)
		} else {
			h.SetHostRulesModerator(func(context.Context, uuid.UUID, string) error {
				calls++
				return blocked
			})
		}
		replay := post(key, body)
		if replay.Code != http.StatusOK || replay.Body.String() != first.Body.String() ||
			replay.Header().Get("Cache-Control") != "no-store" || calls != 1 || f.writes != 1 {
			t.Fatalf("receipt replay = %d, moderation=%d writes=%d", replay.Code, calls, f.writes)
		}
	}
	h.SetHostRulesModerator(func(context.Context, uuid.UUID, string) error { calls++; return nil })
	if changed := post(key, strings.Replace(body, "客户确认", "其他说明", 1)); changed.Code != http.StatusConflict || calls != 1 || f.writes != 1 {
		t.Fatalf("changed retry = %d, moderation=%d writes=%d", changed.Code, calls, f.writes)
	}
	f.lookupErr = xiangwanadmin.ErrScopeForbidden
	if revoked := post(key, body); revoked.Code != http.StatusForbidden || calls != 1 || f.writes != 1 {
		t.Fatalf("denied receipt lookup = %d, moderation=%d writes=%d", revoked.Code, calls, f.writes)
	}
	f.lookupErr = nil
	h.SetHostRulesModerator(func(context.Context, uuid.UUID, string) error {
		calls++
		f.publishErr = xiangwanadmin.ErrScopeForbidden
		return nil
	})
	if revoked := post(uuid.NewString(), body); revoked.Code != http.StatusForbidden || calls != 2 || f.writes != 1 {
		t.Fatalf("revoked during moderation = %d, moderation=%d writes=%d", revoked.Code, calls, f.writes)
	}
}
