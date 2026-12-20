package people

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestInstanceLeaderPresentationIsIndependentAndOrdered(t *testing.T) {
	user := uuid.New()
	input := []LeaderAssignment{{UserID: user, Role: "partner", Description: " 本期协作说明 ", Tags: []string{" 本场标签 "}}}
	items, err := NormalizeLeaderAssignments(input)
	if err != nil || items[0].Description != "本期协作说明" || items[0].Tags[0] != "本场标签" {
		t.Fatalf("normalization: %+v %v", items, err)
	}
	items[0].Tags[0] = "修改"
	if input[0].Tags[0] != " 本场标签 " {
		t.Fatal("normalization mutated caller tags")
	}
	for _, invalid := range []LeaderAssignment{
		{UserID: user, Role: "course_instructor"}, // benefit role is not a display identity
		{UserID: uuid.Nil, Role: "host"},
		{UserID: user, Role: "host", Tags: []string{"重复", "重复"}},
		{UserID: user, Role: "host", Description: "坏\x00内容"},
	} {
		if _, err := NormalizeLeaderAssignments([]LeaderAssignment{invalid}); err == nil {
			t.Fatalf("accepted invalid presentation: %+v", invalid)
		}
	}
	if _, err := NormalizeLeaderAssignments([]LeaderAssignment{input[0], input[0]}); err == nil {
		t.Fatal("duplicate consumer accepted")
	}
	now := time.Now()
	result := ProjectSessionLeaders([]SessionLeaderFacts{
		{BindingID: uuid.New(), PresentationRole: "host", DisplayOrder: 2, DisplayName: "主持人", GrantedAt: now},
		{BindingID: user, PresentationRole: "partner", DisplayOrder: 1, DisplayName: "协办", Description: "仅本期", Tags: []string{"本场"}, GrantedAt: now},
	})
	if len(result) != 2 || result[0].DisplayName != "协办" || result[0].RoleLabel != "协办伙伴" || result[0].Description != "仅本期" || result[0].Tags[0] != "本场" || result[0].RoleCode != "" {
		t.Fatalf("public display: %+v", result)
	}
}
