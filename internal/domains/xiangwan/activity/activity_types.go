package activity

import "regexp"

// Codes are durable identities. Names belong to the tenant's catalogue and
// never determine inheritance or coupon applicability.
var managedActivityTypeCode = regexp.MustCompile(`^[0-9a-f]{32}$`)

func ValidActivityType(value ActivityType) bool {
	switch value {
	case ActivityTypeAIRoundtable, ActivityTypeSpecialEvent, ActivityTypeCourse,
		ActivityTypeCompetition, ActivityTypeCustom:
		return true
	default:
		return managedActivityTypeCode.MatchString(string(value))
	}
}

type ActivityTypeDefinition struct {
	Code    ActivityType `json:"code"`
	Name    string       `json:"name"`
	Version int64        `json:"version"`
}
