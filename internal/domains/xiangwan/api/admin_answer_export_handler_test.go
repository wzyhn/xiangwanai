package xiangwanapi

import (
	"context"
	"encoding/csv"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/google/uuid"
)

type answerExportCatalog struct {
	xiangwanadmin.Catalog
	export func(context.Context, xiangwanadmin.Principal, xiangwanadmin.RegistrationFilter, string) (xiangwanadmin.AnswerExport, error)
}

func (c answerExportCatalog) ExportRegistrationAnswers(ctx context.Context, p xiangwanadmin.Principal, f xiangwanadmin.RegistrationFilter, purpose string) (xiangwanadmin.AnswerExport, error) {
	return c.export(ctx, p, f, purpose)
}

func TestAdminAnswerExportUsesAllFiltersAndSafeHumanReadableCSV(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	series, instance, session := uuid.New(), uuid.New(), uuid.New()
	called := false
	catalog := answerExportCatalog{export: func(ctx context.Context, p xiangwanadmin.Principal, f xiangwanadmin.RegistrationFilter, purpose string) (xiangwanadmin.AnswerExport, error) {
		called = true
		if p.PrincipalID != principal.PrincipalID || p.IdentityLinkID != principal.IdentityLinkID || *f.SeriesID != series || *f.InstanceID != instance || *f.SessionID != session || f.ParticipationState != "confirmed" || purpose != "activity_coordination" {
			t.Fatal("export lost scope or purpose")
		}
		return xiangwanadmin.AnswerExport{Total: 1, AsOf: time.Now().UTC(), Rows: []xiangwanadmin.AnswerExportRow{{RegistrationID: uuid.New(), Name: " =危险公式", Question: "行业", Answer: "其他：教育，AI\n完整内容", InstanceTitle: "活动", SessionTitle: "第一场"}}}, nil
	}}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan/admin/registrations/answer-export?series_id="+series.String()+"&instance_id="+instance.String()+"&session_id="+session.String()+"&participation_status=confirmed&purpose=activity_coordination", nil)
	result := serveAdminCatalog(catalog, &principal, req)
	if result.Code != 200 || !called || result.Header().Get("Cache-Control") != "private, no-store" || !strings.HasPrefix(result.Body.String(), "\ufeff") {
		t.Fatalf("export status/cache: %d %s", result.Code, result.Body.String())
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(result.Body.String(), "\ufeff"))).ReadAll()
	if err != nil || len(rows) != 2 || rows[1][0] != "' =危险公式" || rows[1][4] != "其他：教育，AI\n完整内容" {
		t.Fatalf("CSV lost readable values or formula escaping: %#v %v", rows, err)
	}
	called = false
	for _, suffix := range []string{"", "?purpose=invalid", "?purpose=activity_coordination&format=json", "?purpose=activity_coordination&page=2"} {
		bad := serveAdminCatalog(catalog, &principal, httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan/admin/registrations/answer-export"+suffix, nil))
		if bad.Code != 400 || called {
			t.Fatalf("invalid export query=%s status=%d", suffix, bad.Code)
		}
	}
}

type recordContactCatalog struct {
	xiangwanadmin.Catalog
	read func(context.Context, xiangwanadmin.Principal, string, uuid.UUID, string) (xiangwanadmin.RecordContact, error)
}

func (c recordContactCatalog) GetRecordContact(ctx context.Context, p xiangwanadmin.Principal, k string, id uuid.UUID, purpose string) (xiangwanadmin.RecordContact, error) {
	return c.read(ctx, p, k, id, purpose)
}

func TestAdminFinancialContactIsExactPurposeBoundAndNoStore(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	id, registration := uuid.New(), uuid.New()
	called := false
	for _, kind := range []string{"orders", "refund-cases"} {
		catalog := recordContactCatalog{read: func(ctx context.Context, p xiangwanadmin.Principal, k string, got uuid.UUID, purpose string) (xiangwanadmin.RecordContact, error) {
			called = true
			if got != id || p.PrincipalID != principal.PrincipalID || p.IdentityLinkID != principal.IdentityLinkID || purpose != "activity_coordination" || (kind == "orders" && k != "order") || (kind == "refund-cases" && k != "refund") {
				t.Fatal("contact lost target/purpose")
			}
			return xiangwanadmin.RecordContact{RegistrationID: registration, Name: "报名人", Phone: "+8613800138000"}, nil
		}}
		result := serveAdminCatalog(catalog, &principal, httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan/admin/"+kind+"/"+id.String()+"/contact?purpose=activity_coordination", nil))
		if result.Code != 200 || !called || result.Header().Get("Cache-Control") != "private, no-store" || !strings.Contains(result.Body.String(), registration.String()) {
			t.Fatal("exact contact missing")
		}
		called = false
		bad := serveAdminCatalog(catalog, &principal, httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan/admin/"+kind+"/"+id.String()+"/contact", nil))
		if bad.Code != 400 || called {
			t.Fatal("purpose-free contact accepted")
		}
	}
}
