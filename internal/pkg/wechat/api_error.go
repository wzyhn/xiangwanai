package wechat

import (
	"errors"
	"fmt"
)

// APIError deliberately excludes the provider message: it can echo identities,
// tokens and submitted content. Only the operation and numeric code are safe.
type APIError struct {
	Operation string
	Code      int
}

func (err *APIError) Error() string {
	return fmt.Sprintf("wechat %s error: %d", err.Operation, err.Code)
}

func APIErrorCode(err error) (int, bool) {
	var provider *APIError
	if errors.As(err, &provider) {
		return provider.Code, true
	}
	return 0, false
}
