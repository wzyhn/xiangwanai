package resource

import (
	"reflect"
	"testing"
)

func TestNormalizeManagedReviewBlocks(t *testing.T) {
	policy, _ := NewExternalDomainPolicy([]string{"media.example.com"})
	blocks := []ReviewEditorBlock{{Type: "title", Text: "标题"}, {Type: "text", Text: "正文\n换行"}, {Type: "image_group", Images: []ReviewEditorImage{{URL: "/api/v1/xiangwan/covers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png", Caption: "说明"}}}, {Type: "link", Title: "资料", URL: "https://media.example.com/doc"}, {Type: "video", Title: "回顾", VideoChannel: &ReviewVideoChannel{FinderUserName: "sphExample", FeedID: "123"}}}
	got, err := NormalizeReviewEditorBlocks(blocks, policy)
	if err != nil || !reflect.DeepEqual(got, blocks) {
		t.Fatalf("roundtrip %+v %v", got, err)
	}
	for _, input := range [][]ReviewEditorBlock{nil, {{Type: "image_group"}}, {{Type: "text", Text: "a", URL: "https://media.example.com/"}}, {{Type: "video", Title: "b", URL: "https://evil.example.com/a"}}, {{Type: "title", Text: "a\nb"}}, {{Type: "image_group", Images: []ReviewEditorImage{{URL: "/api/v1/xiangwan/covers/../secrets"}}}}} {
		if _, err := NormalizeReviewEditorBlocks(input, policy); err == nil {
			t.Fatalf("accepted invalid %+v", input)
		}
	}
}
