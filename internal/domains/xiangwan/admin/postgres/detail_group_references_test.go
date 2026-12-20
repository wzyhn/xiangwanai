package postgres

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"reflect"
	"testing"
)

func TestImageGroupReferencesParticipateInCoverGCWriteLocks(t *testing.T) {
	filenames := []string{"0123456789abcdef0123456789abcdef.png", "1123456789abcdef0123456789abcdef.jpg"}
	blocks := []activity.DetailBlock{{Type: activity.DetailBlockTypeImage, Images: []activity.DetailBlockImage{{URL: "/api/v1/xiangwan/covers/" + filenames[1]}, {URL: "/api/v1/xiangwan/covers/" + filenames[0]}, {URL: "/api/v1/xiangwan/covers/" + filenames[1]}}}, {Type: activity.DetailBlockTypeLink, Title: "链接", URL: "https://example.com/a"}}
	created := coverFilenamesFromCreateInstance(xiangwanadmin.CreateInstanceCommand{DetailBlocks: blocks})
	updated := coverFilenamesFromInstanceUpdate(xiangwanadmin.UpdateInstanceCommand{DetailBlocks: &blocks}, "", blocks)
	if !reflect.DeepEqual(created, filenames) || !reflect.DeepEqual(updated, filenames) {
		t.Fatalf("missing group references: %v %v", created, updated)
	}
}
