package activity

import (
	"strings"
	"testing"
)

func TestManagedActivityTypeCode(t *testing.T) {
	for _, value := range []ActivityType{ActivityTypeAIRoundtable, ActivityTypeCustom, "000000000000000000000000000000ab"} {
		if !ValidActivityType(value) {
			t.Fatalf("valid code rejected: %q", value)
		}
	}
	for _, value := range []ActivityType{"all", "", "城市共学", ActivityType(strings.ToUpper(strings.Repeat("a", 32))), "000000000000000000000000000000ab ", "__proto__"} {
		if ValidActivityType(value) {
			t.Fatalf("invalid code accepted: %q", value)
		}
	}
}
