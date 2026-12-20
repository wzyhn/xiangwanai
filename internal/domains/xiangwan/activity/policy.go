package activity

import (
	"context"
	"regexp"
)

var managedPolicyVersionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`)

func ValidManagedPolicyVersion(value string) bool {
	return managedPolicyVersionPattern.MatchString(value)
}

// PublishedPolicy is a request's authoritative managed-policy snapshot. Native
// WeChat privacy authorization remains a separate platform contract.
type PublishedPolicy struct {
	Kind    string `json:"kind"`
	Version string `json:"version"`
	Content string `json:"content"`
}
type policyContextKey struct{}

func WithPublishedPolicies(ctx context.Context, policies []PublishedPolicy) context.Context {
	return context.WithValue(ctx, policyContextKey{}, append([]PublishedPolicy{}, policies...))
}
func PublishedPolicies(ctx context.Context) []PublishedPolicy {
	if ctx == nil {
		return nil
	}
	items, _ := ctx.Value(policyContextKey{}).([]PublishedPolicy)
	return append([]PublishedPolicy{}, items...)
}
func CurrentPolicyVersion(ctx context.Context, kind, fallback string) string {
	for _, item := range PublishedPolicies(ctx) {
		if item.Kind == kind {
			return item.Version
		}
	}
	return fallback
}
func ValidManagedPolicyKind(kind string) bool {
	switch kind {
	case "privacy", "manual_contact", "user_agreement", "cancellation", "customer_service", "external_links":
		return true
	}
	return false
}
