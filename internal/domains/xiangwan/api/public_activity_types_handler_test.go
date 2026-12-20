package xiangwanapi

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"github.com/gin-gonic/gin"
)

type typeCatalogueHome struct{ *fakePublicHomeApplication }

func (typeCatalogueHome) ReadActivityTypes(context.Context) ([]activity.ActivityTypeDefinition, error) {
	return []activity.ActivityTypeDefinition{
		{Code: "000000000000000000000000000000ab", Name: "城市共学", Version: 7},
		{Code: "000000000000000000000000000000ac", Name: "周末运动", Version: 2},
	}, nil
}

func TestPublicActivityTypeCatalogueProjection(t *testing.T) {
	engine := gin.New()
	NewPublicHomeHandler(typeCatalogueHome{&fakePublicHomeApplication{}}).RegisterRoutes(engine.Group("/api/v1/xiangwan"))
	for _, query := range []string{"", "?unexpected=1"} {
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, httptest.NewRequest("GET", "/api/v1/xiangwan/activity-types"+query, nil))
		if query != "" {
			if recorder.Code != 400 {
				t.Fatalf("unexpected query accepted: %d", recorder.Code)
			}
			continue
		}
		if recorder.Code != 200 {
			t.Fatalf("catalogue: %d %s", recorder.Code, recorder.Body.String())
		}
		var body struct {
			Data struct {
				Items []map[string]any `json:"items"`
			} `json:"data"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if len(body.Data.Items) != 2 || len(body.Data.Items[0]) != 2 || body.Data.Items[0]["name"] != "城市共学" || body.Data.Items[1]["name"] != "周末运动" || body.Data.Items[0]["code"] == body.Data.Items[1]["code"] {
			t.Fatalf("public fields: %+v", body)
		}
	}
}
