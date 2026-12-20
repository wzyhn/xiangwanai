package xiangwanapi

import "testing"

func TestMaskedExportCSVDoesNotExecuteOperatorText(t *testing.T) {
	for _, s := range []string{"=HYPERLINK(\"https://example.com\")", " +SUM(1,2)", "\t@SUM(1)", "\r\n-1+2"} {
		if got := safeAdminCSVCell(s); got != "'"+s {
			t.Fatalf("unsafe CSV cell %q -> %q", s, got)
		}
	}
	for _, s := range []string{"普通活动", "AI 圆桌", "", "confirmed"} {
		if got := safeAdminCSVCell(s); got != s {
			t.Fatalf("ordinary text changed %q", got)
		}
	}
}
