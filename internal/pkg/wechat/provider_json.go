package wechat

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"unicode/utf8"
)

var errProviderJSON = errors.New("wechat: ambiguous or invalid provider JSON")

// DecodeXPayJSONObject allows provider extensions while refusing ambiguous
// names and invalid Unicode before encoding/json can select a financial fact.
// Protocol field names are ASCII; PascalCase callbacks and lowercase query
// responses share the same case-insensitive duplicate protection. No provider
// diagnostics or credential-bearing content enters the returned error.
func DecodeXPayJSONObject(raw []byte, target any) error {
	if len(raw) > 1<<20 {
		return errProviderJSON
	}
	return decodeProviderJSONObject(raw, target, false)
}

// Work text keeps its original lowercase-key contract. Both consumers use
// the same bounded grammar, without making payment depend on a product domain.
func decodeProviderJSONObject(raw []byte, target any, lowercaseKeys bool) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' || !utf8.Valid(raw) {
		return errProviderJSON
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	remaining := 8192
	if providerJSONValue(decoder, 0, &remaining, lowercaseKeys) != nil {
		return errProviderJSON
	}
	if _, err := decoder.Token(); err != io.EOF || json.Unmarshal(raw, target) != nil {
		return errProviderJSON
	}
	return nil
}

func providerJSONValue(decoder *json.Decoder, depth int, remaining *int, lowercaseKeys bool) error {
	*remaining--
	if depth > 16 || *remaining < 0 {
		return errProviderJSON
	}
	token, err := decoder.Token()
	if err != nil {
		return errProviderJSON
	}
	if value, ok := token.(string); ok && (strings.ContainsRune(value, utf8.RuneError) || strings.ContainsRune(value, 0)) {
		return errProviderJSON
	}
	delim, ok := token.(json.Delim)
	if !ok {
		return nil
	}
	if delim != '{' && delim != '[' {
		return errProviderJSON
	}
	seen := map[string]bool{}
	for decoder.More() {
		if delim == '{' {
			key, keyErr := decoder.Token()
			name, valid := key.(string)
			canonical := strings.ToLower(name)
			if keyErr != nil || !valid || lowercaseKeys && name != canonical || seen[canonical] || strings.IndexFunc(name, func(r rune) bool { return r < 32 || r > 126 }) >= 0 {
				return errProviderJSON
			}
			seen[canonical] = true
		}
		if providerJSONValue(decoder, depth+1, remaining, lowercaseKeys) != nil {
			return errProviderJSON
		}
	}
	end, err := decoder.Token()
	if err != nil || delim == '{' && end != json.Delim('}') || delim == '[' && end != json.Delim(']') {
		return errProviderJSON
	}
	return nil
}
