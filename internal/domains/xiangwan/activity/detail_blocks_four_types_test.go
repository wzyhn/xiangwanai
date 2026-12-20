package activity

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestFourActivityDetailBlocksRoundTrip(t *testing.T) {
	raw := `[{"type":"title","title":" 活动安排 "},{"type":"text","body":" 第一行\n第二行 "},{"type":"image","images":[{"url":"/api/v1/xiangwan/covers/0123456789abcdef0123456789abcdef.png","caption":" 现场 "},{"url":"https://cdn.example.com/b.jpg"}]},{"type":"link","title":" 资料 ","url":" https://example.com/materials?from=activity "}]`
	blocks, err := ProjectDetailBlocks([]byte(raw))
	if err != nil || len(blocks) != 4 {
		t.Fatalf("project four blocks: %+v %v", blocks, err)
	}
	if blocks[0].Title != "活动安排" || blocks[1].Title != "" || blocks[1].Body != "第一行\n第二行" || blocks[2].Images[0].Caption != "现场" || len(blocks[2].Images) != 2 || blocks[3].URL != "https://example.com/materials?from=activity" {
		t.Fatalf("bad normalization: %+v", blocks)
	}
	encoded, err := json.Marshal(blocks)
	if err != nil {
		t.Fatal(err)
	}
	var objects []map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &objects); err != nil {
		t.Fatal(err)
	}
	for index, count := range []int{2, 2, 2, 3} {
		if len(objects[index]) != count {
			t.Fatalf("foreign fields: %s", encoded)
		}
	}
	second, err := ProjectDetailBlocks(encoded)
	if err != nil || !detailBlocksEqual(blocks, second) {
		t.Fatalf("round trip: %+v %v", second, err)
	}
}

func TestFourActivityDetailBlocksRejectUnsafeOrIncompleteInput(t *testing.T) {
	cases := []DetailBlock{
		{Type: DetailBlockTypeTitle, Title: "\n"},
		{Type: DetailBlockTypeTitle, Title: "标题", Body: "混合文本"},
		{Type: DetailBlockTypeText, Body: strings.Repeat("字", 4001)},
		{Type: DetailBlockTypeImage, Images: []DetailBlockImage{}},
		{Type: DetailBlockTypeImage, Images: []DetailBlockImage{{URL: "javascript:alert(1)"}}},
		{Type: DetailBlockTypeImage, URL: "https://example.com/a.jpg", Images: []DetailBlockImage{{URL: "https://example.com/b.jpg"}}},
		{Type: DetailBlockTypeLink, Title: "资料", URL: "http://example.com/a"},
		{Type: DetailBlockTypeLink, Title: "资料", URL: "https://user:password@example.com/a"},
		{Type: DetailBlockTypeLink, Title: "资料", URL: "https://example.com/a#secret"},
		{Type: DetailBlockTypeLink, Title: "资料", URL: "https://example.com/%0d%0aheader"},
	}
	for index, block := range cases {
		if _, err := NormalizeDetailBlocks([]DetailBlock{block}); err == nil {
			t.Fatalf("case %d accepted", index)
		}
	}
	images := make([]DetailBlockImage, MaxDetailBlockImages+1)
	for index := range images {
		images[index].URL = "https://example.com/a.jpg"
	}
	if _, err := NormalizeDetailBlocks([]DetailBlock{{Type: DetailBlockTypeImage, Images: images}}); err == nil {
		t.Fatal("oversized image group accepted")
	}
	if _, err := NormalizeDetailBlocks([]DetailBlock{{Type: DetailBlockTypeImage, Images: images[:MaxDetailBlockImages]}}); err != nil {
		t.Fatal(err)
	}
}

func TestImageGroupNormalizationDoesNotMutateCaller(t *testing.T) {
	images := []DetailBlockImage{{URL: " https://example.com/a.jpg ", Caption: " 说明 "}}
	normalized, err := NormalizeDetailBlocks([]DetailBlock{{Type: DetailBlockTypeImage, Images: images}})
	if err != nil {
		t.Fatal(err)
	}
	if images[0].Caption != " 说明 " || normalized[0].Images[0].Caption != "说明" {
		t.Fatal("caller mutated")
	}
}
