package xiangwanapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
)

var errAmbiguousJSON = errors.New("ambiguous JSON object")

// uniqueJSONBody keeps the handler's existing size limit and error mapping.
// encoding/json otherwise silently accepts the last occurrence of a field,
// including escaped spellings. Validate keys before any command is decoded.
// This wrapper is only used after a handler has bounded its request body.
func uniqueJSONBody(body io.Reader) io.Reader {
	return &uniqueJSONReader{body: body}
}

type uniqueJSONReader struct {
	body   io.Reader
	reader *bytes.Reader
	err    error
}

func (r *uniqueJSONReader) Read(buffer []byte) (int, error) {
	if r.reader == nil && r.err == nil {
		data, err := io.ReadAll(r.body)
		if err == nil && len(bytes.TrimSpace(data)) != 0 {
			decoder := json.NewDecoder(bytes.NewReader(data))
			// Token validation must not round large integer amounts through a float.
			decoder.UseNumber()
			err = readUniqueJSONValue(decoder, 0)
			if errors.Is(err, io.EOF) {
				err = io.ErrUnexpectedEOF
			}
			if err == nil {
				if _, trailing := decoder.Token(); trailing != io.EOF {
					err = errAmbiguousJSON
				}
			}
		}
		if err != nil {
			r.err = err
		} else {
			r.reader = bytes.NewReader(data)
		}
	}
	if r.err != nil {
		return 0, r.err
	}
	return r.reader.Read(buffer)
}

func readUniqueJSONValue(decoder *json.Decoder, depth int) error {
	// All Xiangwan request contracts are shallow; bound hostile nesting before
	// recursive token inspection can consume an unbounded call stack.
	if depth > 64 {
		return errAmbiguousJSON
	}
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	delimiter, container := token.(json.Delim)
	if !container {
		return nil
	}
	if delimiter != '{' && delimiter != '[' {
		return errAmbiguousJSON
	}
	keys := map[string]struct{}{}
	for decoder.More() {
		if delimiter == '{' {
			keyToken, err := decoder.Token()
			if err != nil {
				return err
			}
			key, ok := keyToken.(string)
			if !ok {
				return errAmbiguousJSON
			}
			if _, duplicate := keys[key]; duplicate {
				return errAmbiguousJSON
			}
			keys[key] = struct{}{}
		}
		if err := readUniqueJSONValue(decoder, depth+1); err != nil {
			return err
		}
	}
	_, err = decoder.Token()
	return err
}
