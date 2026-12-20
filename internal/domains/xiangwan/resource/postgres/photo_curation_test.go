package resourcepostgres

import (
	"errors"
	"strings"
	"testing"

	contentstandalonepg "github.com/wzyhn/xiangwanai/internal/capabilities/content/standalonepg"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/google/uuid"
)

func TestManagedPublicationPreviewUsesOriginalPhotoSlots(t *testing.T) {
	t.Parallel()
	first, cover := uuid.New(), uuid.New()
	blocks := []contentstandalonepg.ReviewBlock{
		{ID: uuid.New(), Type: "text", Data: []byte(`{"managed_kind":"title","text":"标题"}`)},
		{ID: first, Type: "image", Data: []byte(`{"managed_kind":"image_group","url":"https://media.example.com/hidden.png"}`)},
		{ID: uuid.New(), Type: "text", Data: []byte(`{"managed_kind":"text","text":"中间正文"}`)},
		{ID: cover, Type: "image", Data: []byte(`{"managed_kind":"image_group","url":"https://media.example.com/cover.png","label":"封面说明"}`)},
		{ID: uuid.New(), Type: "link", Data: []byte(`{"managed_kind":"link","url":"https://media.example.com/link","label":"资料"}`)},
	}
	projected, err := projectManagedReviewPreview(blocks, managedPhotoPlan{Ordered: []uuid.UUID{cover}, Cover: &cover})
	if err != nil || len(projected) != 4 {
		t.Fatalf("publication preview: %+v %v", projected, err)
	}
	if projected[0].Type != "title" || !projected[1].IsCover || projected[1].Images[0].Caption != "封面说明" ||
		projected[2].Text != "中间正文" || projected[3].Type != "link" {
		t.Fatalf("review preview did not preserve non-photo slots: %+v", projected)
	}
}

func TestManagedReviewFingerprintKeepsTokenlessOperationBytes(t *testing.T) {
	t.Parallel()
	command := resource.ManagedReviewCommand{Action: "publish", InstanceID: uuid.New(), ExpectedVersion: 9, ExpectedTargetVersion: 2}
	previous := managedDigest(struct {
		Action          string
		Instance        uuid.UUID
		Version, Target int64
		Title           string
		Blocks          []resource.ReviewEditorBlock
	}{command.Action, command.InstanceID, command.ExpectedVersion, command.ExpectedTargetVersion, command.Title, command.Blocks})
	if got := managedReviewWriteDigest(command); got != previous {
		t.Fatalf("pre-existing fingerprint changed: %s != %s", got, previous)
	}
	command.ExpectedPreviewToken = strings.Repeat("a", 64)
	first := managedReviewWriteDigest(command)
	command.ExpectedPreviewToken = strings.Repeat("b", 64)
	if first == previous || first == managedReviewWriteDigest(command) {
		t.Fatal("publish fingerprint did not bind the token")
	}
}

func TestPhotoCurationIDsRoundTripAndRejectDuplicateOrMalformed(t *testing.T) {
	t.Parallel()
	first, second := uuid.New(), uuid.New()
	encoded, err := encodePhotoIDs([]uuid.UUID{second, first})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodePhotoIDs(encoded)
	if err != nil || !equalPhotoIDs(decoded, []uuid.UUID{second, first}) {
		t.Fatalf("photo order round trip = %v, %v", decoded, err)
	}
	for _, ids := range [][]uuid.UUID{{first, first}, {uuid.Nil}} {
		if _, err := encodePhotoIDs(ids); !errors.Is(err, resource.ErrInvalidPhotoCuration) {
			t.Fatalf("encode invalid photo ids %v = %v", ids, err)
		}
	}
	for _, raw := range []string{`["not-a-uuid"]`, `null`, `{"wrong":"shape"}`,
		`["` + first.String() + `","` + first.String() + `"]`} {
		if _, err := decodePhotoIDs([]byte(raw)); !errors.Is(err, resource.ErrInvalidPhotoCuration) {
			t.Fatalf("decode invalid photo ids %s = %v", raw, err)
		}
	}
}

func TestInheritPhotoOrderMatchesFilesAndRepeatedURLsByOccurrence(t *testing.T) {
	t.Parallel()
	file := uuid.New()
	first, hidden, oldFile, removed := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	newFirst, newHidden, newFile, added := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	const duplicate = "url:https://media.example.com/duplicate.png"
	before := []managedReviewPhoto{
		{id: first, asset: duplicate, caption: "first"}, {id: hidden, asset: duplicate, caption: "hidden"},
		{id: oldFile, asset: "file:" + file.String()}, {id: removed, asset: "url:https://media.example.com/removed.png"},
	}
	after := []managedReviewPhoto{
		{id: added, asset: "url:https://media.example.com/added.png"}, {id: newHidden, asset: duplicate, caption: "hidden"},
		{id: newFile, asset: "file:" + file.String()}, {id: newFirst, asset: duplicate, caption: "first"},
	}
	receipt := resource.PhotoCurationReceipt{OrderedBlockIDs: []uuid.UUID{removed, oldFile, first}, CoverBlockID: &oldFile}
	ordered, cover := inheritPhotoOrder(receipt, before, after)
	if !equalPhotoIDs(ordered, []uuid.UUID{newFile, newFirst, added}) || cover == nil || *cover != newFile {
		t.Fatalf("inherited photos = %v, cover = %v", ordered, cover)
	}
	receipt.CoverBlockID = &removed
	if _, cover := inheritPhotoOrder(receipt, before, after); cover != nil {
		t.Fatalf("removed cover survived: %v", cover)
	}
	if ordered, _ := inheritPhotoOrder(resource.PhotoCurationReceipt{}, before, after[1:]); len(ordered) != 0 {
		t.Fatalf("an all-hidden gallery became public: %v", ordered)
	}
	for _, caption := range []string{"hidden", "updated caption"} {
		ordered, _ := inheritPhotoOrder(receipt, before, []managedReviewPhoto{{id: newHidden, asset: duplicate, caption: caption}})
		if len(ordered) != 0 {
			t.Fatalf("one of the duplicate photos was removed; hidden copy with caption %q became public", caption)
		}
	}
	if ordered, _ := inheritPhotoOrder(receipt, before, []managedReviewPhoto{{id: newFirst, asset: duplicate, caption: "first"}}); !equalPhotoIDs(ordered, []uuid.UUID{newFirst}) {
		t.Fatalf("removing the hidden copy removed the matching visible photo: %v", ordered)
	}
}

func TestPublicReviewPhotoCurationFiltersAllImageAccessPaths(t *testing.T) {
	t.Parallel()
	for path, query := range map[string]string{
		"review detail":          publicReviewSelect,
		"past highlight preview": pastHighlightPhotoSelect,
		"past highlight context": pastHighlightContextSelect,
		"previous review":        previousReviewSelect,
		"published file bytes":   publicFileGrantSelect,
	} {
		if !strings.Contains(query, "xiangwan_review_photo_curations") ||
			!strings.Contains(query, "ordered_block_ids ?") ||
			!strings.Contains(query, "ORDER BY photo_curation.version DESC") {
			t.Errorf("%s lost current curation gate", path)
		}
	}
	if !strings.Contains(previousReviewSelect, "AS has_published_review") ||
		!strings.Contains(previousReviewSelect, "visible_curation.ordered_block_ids ? visible_block.id::TEXT") {
		t.Fatal("previous review visibility flag ignores an all-hidden photo-only review")
	}
}
