package resource

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var ErrManagedReviewPreviewChanged = errors.New("managed review publication preview changed")

var managedReviewPreviewToken = regexp.MustCompile(`^[0-9a-f]{64}$`)

func ValidManagedReviewPreviewToken(value string) bool {
	return managedReviewPreviewToken.MatchString(value)
}

// ReviewEditorBlock is operator-authored input. Published body truth lives in
// the existing immutable Content revision, not in a parallel JSON document.
type ReviewEditorBlock struct {
	File         *ReviewEditorFile   `json:"file,omitempty"`
	Type         string              `json:"type"`
	Text         string              `json:"text,omitempty"`
	Title        string              `json:"title,omitempty"`
	URL          string              `json:"url,omitempty"`
	Images       []ReviewEditorImage `json:"images,omitempty"`
	VideoChannel *ReviewVideoChannel `json:"video_channel,omitempty"`
}
type ReviewEditorFile struct {
	FileID   uuid.UUID `json:"file_id"`
	Kind     string    `json:"kind"`
	SHA256   string    `json:"sha256"`
	Reviewed bool      `json:"reviewed"`
}
type ReviewEditorImage struct {
	URL     string `json:"url"`
	Caption string `json:"caption,omitempty"`
}
type ManagedReviewState struct {
	Version               int64                            `json:"version"`
	DraftRelationID       *uuid.UUID                       `json:"draft_relation_id"`
	PublishedRelationID   *uuid.UUID                       `json:"published_relation_id"`
	Title                 string                           `json:"title"`
	Blocks                []ReviewEditorBlock              `json:"blocks"`
	ExpectedTargetVersion int64                            `json:"expected_target_version"`
	HasUnpublishedChanges bool                             `json:"has_unpublished_changes"`
	PublicationPreview    *ManagedReviewPublicationPreview `json:"publication_preview,omitempty"`
}
type ManagedReviewPublicationPreview struct {
	Token  string                      `json:"token"`
	Blocks []ManagedReviewPreviewBlock `json:"blocks"`
}
type ManagedReviewPreviewBlock struct {
	ReviewEditorBlock
	IsCover bool `json:"is_cover,omitempty"`
}
type ManagedReviewCommand struct {
	ActorID               uuid.UUID
	IdentityLinkID        uuid.UUID
	InstanceID            uuid.UUID
	OperationID           uuid.UUID
	RequestID             string
	ExpectedVersion       int64               `json:"expected_version"`
	ExpectedTargetVersion int64               `json:"expected_target_version"`
	Title                 string              `json:"title"`
	Blocks                []ReviewEditorBlock `json:"blocks"`
	Action                string
	ReviewReason          string
	ExpectedPreviewToken  string
}
type ReviewSelection struct {
	Version            int64            `json:"version"`
	SelectedInstanceID *uuid.UUID       `json:"selected_instance_id"`
	Selected           *ReviewCandidate `json:"selected"`
}
type ReviewCandidate struct {
	InstanceID  uuid.UUID `json:"instance_id"`
	Title       string    `json:"title"`
	CompletedAt string    `json:"completed_at"`
	Images      []string  `json:"images"`
	Available   bool      `json:"available"`
}
type ManagedReviewWorkflow interface {
	ReadManagedReview(context.Context, ReviewResourceListCommand) (ManagedReviewState, error)
	WriteManagedReview(context.Context, ManagedReviewCommand) (ManagedReviewState, error)
	ListReviewCandidates(context.Context, ReviewResourceListCommand, uuid.UUID) ([]ReviewCandidate, error)
	ReadReviewSelection(context.Context, ReviewResourceListCommand) (ReviewSelection, error)
	SaveReviewSelection(context.Context, ReviewResourceListCommand, uuid.UUID, int64, *uuid.UUID) (ReviewSelection, error)
}

// ReviewWriteURLs normalizes a command for comparison with an existing receipt.
// Writers must call CheckNewWrite before applying a command with no matching receipt.
type ReviewWriteURLs struct {
	policy  ExternalDomainPolicy
	blocked bool
}

func NewReviewWriteURLs(policy ExternalDomainPolicy) *ReviewWriteURLs {
	return &ReviewWriteURLs{policy: policy}
}

func (urls *ReviewWriteURLs) CanonicalURL(raw string) (string, bool) {
	canonical, host, valid := canonicalExternalURL(raw)
	if valid && !urls.policy.allowsHost(host) {
		urls.blocked = true
	}
	return canonical, valid
}

func (urls *ReviewWriteURLs) CanonicalImageURL(raw string) (string, bool) {
	return canonicalReviewImageURL(raw, urls.CanonicalURL)
}

func (urls *ReviewWriteURLs) NormalizeBlocks(input []ReviewEditorBlock) ([]ReviewEditorBlock, error) {
	return normalizeReviewEditorBlocks(input, urls.CanonicalURL)
}

func (urls *ReviewWriteURLs) CheckNewWrite() error {
	if urls.blocked {
		return ErrReviewResourceExternalLink
	}
	return nil
}

func NormalizeReviewEditorBlocks(input []ReviewEditorBlock, policy ExternalDomainPolicy) ([]ReviewEditorBlock, error) {
	return normalizeReviewEditorBlocks(input, policy.AllowURL)
}

func normalizeReviewEditorBlocks(input []ReviewEditorBlock, canonicalURL func(string) (string, bool)) ([]ReviewEditorBlock, error) {
	if len(input) < 1 || len(input) > 20 {
		return nil, ErrInvalidReviewResourceCommand
	}
	result := make([]ReviewEditorBlock, 0, len(input))
	imageCount := 0
	text := func(value string, max int, multiline bool) bool {
		if !utf8.ValidString(value) || utf8.RuneCountInString(value) > max {
			return false
		}
		for _, r := range value {
			if unicode.IsControl(r) && !(multiline && r == '\n') {
				return false
			}
		}
		return true
	}
	for _, b := range input {
		if b.File != nil && b.Type != "file" {
			return nil, ErrInvalidReviewResourceCommand
		}
		b.Text = strings.TrimSpace(strings.ReplaceAll(b.Text, "\r\n", "\n"))
		b.Title = strings.TrimSpace(b.Title)
		b.URL = strings.TrimSpace(b.URL)
		if !text(b.Text, 8000, true) || !text(b.Title, 160, false) {
			return nil, ErrInvalidReviewResourceCommand
		}
		switch b.Type {
		case "file":
			if b.File == nil || b.File.FileID == uuid.Nil || b.File.FileID.Version() != 4 || b.File.FileID.Variant() != uuid.RFC4122 || !b.File.Reviewed || !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(b.File.SHA256) || b.Title == "" || b.Text != "" || b.URL != "" || len(b.Images) > 0 || b.VideoChannel != nil {
				return nil, ErrInvalidReviewResourceCommand
			}
			switch b.File.Kind {
			case "photo":
				imageCount++
			case "video", "audio", "material":
			default:
				return nil, ErrInvalidReviewResourceCommand
			}
		case "title", "text":
			if b.Text == "" || b.Title != "" || b.URL != "" || len(b.Images) > 0 || b.VideoChannel != nil || b.Type == "title" && !text(b.Text, 160, false) {
				return nil, ErrInvalidReviewResourceCommand
			}
		case "image_group":
			if len(b.Images) < 1 || len(b.Images) > 20 || b.Text != "" || b.Title != "" || b.URL != "" || b.VideoChannel != nil {
				return nil, ErrInvalidReviewResourceCommand
			}
			images := make([]ReviewEditorImage, 0, len(b.Images))
			for _, im := range b.Images {
				url, ok := canonicalReviewImageURL(strings.TrimSpace(im.URL), canonicalURL)
				im.Caption = strings.TrimSpace(im.Caption)
				if !ok {
					return nil, ErrReviewResourceExternalLink
				}
				if !text(im.Caption, 240, false) {
					return nil, ErrInvalidReviewResourceCommand
				}
				images = append(images, ReviewEditorImage{URL: url, Caption: im.Caption})
			}
			b.Images = images
			imageCount += len(images)
		case "link", "video":
			if b.Text != "" || len(b.Images) > 0 || b.Title == "" {
				return nil, ErrInvalidReviewResourceCommand
			}
			if b.Type == "video" && b.VideoChannel != nil {
				if b.URL != "" || !ValidReviewVideoChannel(*b.VideoChannel) {
					return nil, ErrInvalidReviewResourceCommand
				}
			} else {
				if b.VideoChannel != nil {
					return nil, ErrInvalidReviewResourceCommand
				}
				url, ok := canonicalURL(b.URL)
				if !ok {
					return nil, ErrReviewResourceExternalLink
				}
				b.URL = url
			}
		default:
			return nil, ErrInvalidReviewResourceCommand
		}
		result = append(result, b)
	}
	if imageCount > 30 {
		return nil, ErrInvalidReviewResourceCommand
	}
	return result, nil
}

var reviewCoverPath = regexp.MustCompile(`^/api/v1/xiangwan/covers/[0-9a-f]{32}\.(jpg|png|webp)$`)

// CanonicalReviewImageURL permits only generated local cover paths or policy URLs.
func CanonicalReviewImageURL(value string, policy ExternalDomainPolicy) (string, bool) {
	return canonicalReviewImageURL(value, policy.AllowURL)
}

func canonicalReviewImageURL(value string, canonicalURL func(string) (string, bool)) (string, bool) {
	if reviewCoverPath.MatchString(value) {
		return value, true
	}
	return canonicalURL(value)
}
