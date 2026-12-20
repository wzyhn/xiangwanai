package people

import (
	"errors"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// LeaderAssignment is presentation for one exact Instance. It never grants a
// Canonical role, establishes a People binding, or changes a consumer profile.
// Array order is the display order; one consumer appears at most once.
type LeaderAssignment struct {
	UserID      uuid.UUID `json:"user_id"`
	Role        string    `json:"role"`
	RoleName    string    `json:"role_name,omitempty"`
	Description string    `json:"description"`
	Tags        []string  `json:"tags"`
}

var ErrInvalidLeaderAssignment = errors.New("invalid xiangwan Instance leader presentation")

var customPresentationRole = regexp.MustCompile(`^custom_[0-9a-f]{32}$`)

func ValidPresentationRole(role string) bool {
	return PresentationRoleLabel(role) != "" || customPresentationRole.MatchString(role)
}

func PresentationAssignmentLabel(role, name string) string {
	if ValidPresentationRole(role) && strings.TrimSpace(name) == name && name != "" && validPresentationText(name, 40, false) {
		return name
	}
	return PresentationRoleLabel(role)
}

func PresentationRoleLabel(role string) string {
	switch role {
	case "leader":
		return "本场领队"
	case "host":
		return "主持人"
	case "speaker":
		return "分享嘉宾"
	case "invited_guest":
		return "特邀嘉宾"
	case "partner":
		return "协办伙伴"
	case "other":
		return "其他"
	default:
		return ""
	}
}

func NormalizeLeaderAssignments(input []LeaderAssignment) ([]LeaderAssignment, error) {
	if len(input) > MaxSessionLeaders {
		return nil, ErrInvalidLeaderAssignment
	}
	result := make([]LeaderAssignment, 0, len(input))
	seen := make(map[uuid.UUID]bool, len(input))
	for _, item := range input {
		item.Description = strings.TrimSpace(strings.ReplaceAll(item.Description, "\r\n", "\n"))
		if item.UserID == uuid.Nil || seen[item.UserID] || !ValidPresentationRole(item.Role) ||
			!validPresentationText(item.Description, 600, true) || len(item.Tags) > 8 {
			return nil, ErrInvalidLeaderAssignment
		}
		seen[item.UserID] = true
		tags := make([]string, 0, len(item.Tags))
		seenTags := make(map[string]bool, len(item.Tags))
		for _, tag := range item.Tags {
			tag = strings.TrimSpace(tag)
			if tag == "" || seenTags[tag] || !validPresentationText(tag, 30, false) {
				return nil, ErrInvalidLeaderAssignment
			}
			seenTags[tag] = true
			tags = append(tags, tag)
		}
		item.Tags = tags
		result = append(result, item)
	}
	return result, nil
}

func validPresentationText(value string, maximum int, multiline bool) bool {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > maximum {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) && !(multiline && r == '\n') {
			return false
		}
	}
	return true
}
