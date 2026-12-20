package activity

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

type DetailBlockType string

const (
	DetailBlockTypeTitle DetailBlockType = "title"
	DetailBlockTypeText  DetailBlockType = "text"
	DetailBlockTypeImage DetailBlockType = "image"
	DetailBlockTypeLink  DetailBlockType = "link"
)

const (
	// MaxInstanceDetailBlocks caps the per-Instance content blocks so one
	// public detail page stays bounded.
	MaxInstanceDetailBlocks    = 20
	MaxDetailBlockImages       = 20
	maxDetailBlockTitleRunes   = 120
	maxDetailBlockBodyRunes    = 4000
	maxDetailBlockCaptionRunes = 200
)

var ErrInvalidDetailBlocks = errors.New("invalid xiangwan Instance detail blocks")

// detailBlockCoverPathPattern pins the relative image URL shape to the public
// cover route the runtime actually serves (CoverImagePath in the api package):
// one server-generated 32-hex filename with an accepted extension.
var detailBlockCoverPathPattern = regexp.MustCompile(
	`^/api/v1/xiangwan/covers/[0-9a-f]{32}\.(jpg|png|webp)$`,
)

var detailBlockEncodedControlPattern = regexp.MustCompile(`(?i)%(00|0a|0d)`)

// DetailBlock is an ordered title, text, image group or HTTPS link. The old
// combined text and single-image shapes remain readable; new editors use
// independent title/text blocks and Images. No historical backfill is needed.
type DetailBlockImage struct {
	URL     string `json:"url"`
	Caption string `json:"caption,omitempty"`
}

type DetailBlock struct {
	Type    DetailBlockType    `json:"type"`
	Title   string             `json:"title,omitempty"`
	Body    string             `json:"body,omitempty"`
	URL     string             `json:"url,omitempty"`
	Caption string             `json:"caption,omitempty"`
	Images  []DetailBlockImage `json:"images,omitempty"`
}

func (block DetailBlock) MarshalJSON() ([]byte, error) {
	switch block.Type {
	case DetailBlockTypeTitle:
		return json.Marshal(struct {
			Type  DetailBlockType `json:"type"`
			Title string          `json:"title"`
		}{block.Type, block.Title})
	case DetailBlockTypeText:
		if block.Title == "" {
			return json.Marshal(struct {
				Type DetailBlockType `json:"type"`
				Body string          `json:"body"`
			}{block.Type, block.Body})
		}
		return json.Marshal(struct {
			Type  DetailBlockType `json:"type"`
			Title string          `json:"title"`
			Body  string          `json:"body"`
		}{Type: block.Type, Title: block.Title, Body: block.Body})
	case DetailBlockTypeImage:
		if block.Images != nil {
			return json.Marshal(struct {
				Type   DetailBlockType    `json:"type"`
				Images []DetailBlockImage `json:"images"`
			}{block.Type, block.Images})
		}
		return json.Marshal(struct {
			Type    DetailBlockType `json:"type"`
			URL     string          `json:"url"`
			Caption string          `json:"caption"`
		}{Type: block.Type, URL: block.URL, Caption: block.Caption})
	case DetailBlockTypeLink:
		return json.Marshal(struct {
			Type  DetailBlockType `json:"type"`
			Title string          `json:"title"`
			URL   string          `json:"url"`
		}{block.Type, block.Title, block.URL})
	default:
		return nil, fmt.Errorf("%w: unknown block type %q", ErrInvalidDetailBlocks, block.Type)
	}
}

// ValidDetailBlock reports whether one block is complete and well-formed. The
// value must already be normalized (trimmed); use NormalizeDetailBlocks on
// untrusted input.
func ValidDetailBlock(block DetailBlock) bool {
	switch block.Type {
	case DetailBlockTypeTitle:
		return validDetailBlockText(block.Title, maxDetailBlockTitleRunes) && block.Body == "" && block.URL == "" && block.Caption == "" && block.Images == nil
	case DetailBlockTypeText:
		return validDetailBlockOptionalText(block.Title, maxDetailBlockTitleRunes) &&
			validDetailBlockBody(block.Body) &&
			block.URL == "" && block.Caption == "" && block.Images == nil
	case DetailBlockTypeImage:
		if block.Images != nil {
			if len(block.Images) == 0 || len(block.Images) > MaxDetailBlockImages || block.Title != "" || block.Body != "" || block.URL != "" || block.Caption != "" {
				return false
			}
			for _, image := range block.Images {
				if !ValidDetailBlockImageURL(image.URL) || !validDetailBlockOptionalText(image.Caption, maxDetailBlockCaptionRunes) {
					return false
				}
			}
			return true
		}
		return ValidDetailBlockImageURL(block.URL) &&
			validDetailBlockOptionalText(block.Caption, maxDetailBlockCaptionRunes) &&
			block.Title == "" && block.Body == ""
	case DetailBlockTypeLink:
		return validDetailBlockText(block.Title, maxDetailBlockTitleRunes) && ValidDetailBlockLinkURL(block.URL) && block.Body == "" && block.Caption == "" && block.Images == nil
	default:
		return false
	}
}

// Links are displayed and explicitly copied, never fetched by the server.
func ValidDetailBlockLinkURL(value string) bool {
	return validHTTPSHeroURL(value) && !strings.ContainsAny(value, " \t\r\n") &&
		!detailBlockEncodedControlPattern.MatchString(value)
}

// ValidDetailBlockImageURL accepts the public relative cover path the runtime
// serves or an absolute https URL without a fragment, mirroring the 783/785
// image URL contract.
func ValidDetailBlockImageURL(value string) bool {
	return detailBlockCoverPathPattern.MatchString(value) || validHTTPSHeroURL(value)
}

// NormalizeDetailBlocks trims every text field and validates the whole list
// for an administrator write: nil becomes an explicit empty list, and any
// invalid element rejects the entire command.
func NormalizeDetailBlocks(blocks []DetailBlock) ([]DetailBlock, error) {
	normalized := make([]DetailBlock, 0, len(blocks))
	for _, block := range blocks {
		block.Title = strings.TrimSpace(block.Title)
		block.Body = strings.TrimSpace(block.Body)
		block.URL = strings.TrimSpace(block.URL)
		block.Caption = strings.TrimSpace(block.Caption)
		if block.Images != nil {
			images := make([]DetailBlockImage, len(block.Images))
			for index, image := range block.Images {
				images[index] = DetailBlockImage{URL: strings.TrimSpace(image.URL), Caption: strings.TrimSpace(image.Caption)}
			}
			block.Images = images
		}
		if !ValidDetailBlock(block) {
			return nil, ErrInvalidDetailBlocks
		}
		normalized = append(normalized, block)
	}
	if len(normalized) > MaxInstanceDetailBlocks {
		return nil, ErrInvalidDetailBlocks
	}
	return normalized, nil
}

// ProjectDetailBlocks decodes the stored JSONB array and keeps only the
// elements that normalize to a valid block; invalid elements are dropped so a
// single malformed entry never takes the public detail page down. A
// top-level value that is not a JSON array is a storage conflict the 786
// CHECK constraint makes impossible, so it is an error, not an empty list.
func ProjectDetailBlocks(raw []byte) ([]DetailBlock, error) {
	blocks := make([]DetailBlock, 0)
	if len(strings.TrimSpace(string(raw))) == 0 {
		return blocks, nil
	}
	var elements []json.RawMessage
	if err := json.Unmarshal(raw, &elements); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidDetailBlocks, err)
	}
	if len(elements) > MaxInstanceDetailBlocks {
		elements = elements[:MaxInstanceDetailBlocks]
	}
	for _, element := range elements {
		var block DetailBlock
		if err := json.Unmarshal(element, &block); err != nil {
			continue
		}
		normalized, err := NormalizeDetailBlocks([]DetailBlock{block})
		if err != nil {
			continue
		}
		blocks = append(blocks, normalized[0])
	}
	return blocks, nil
}

func validDetailBlockText(value string, maxRunes int) bool {
	return value != "" && value == strings.TrimSpace(value) &&
		len([]rune(value)) <= maxRunes && !containsControl(value)
}

// validDetailBlockBody mirrors the BrandIntro rule: long-form text may carry
// newlines, only trimming and the rune cap apply.
func validDetailBlockBody(value string) bool {
	return value != "" && value == strings.TrimSpace(value) &&
		len([]rune(value)) <= maxDetailBlockBodyRunes
}

func validDetailBlockOptionalText(value string, maxRunes int) bool {
	return value == strings.TrimSpace(value) &&
		len([]rune(value)) <= maxRunes && !containsControl(value)
}
