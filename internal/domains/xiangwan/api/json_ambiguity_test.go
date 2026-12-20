package xiangwanapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
)

func TestAdminCatalogRejectsDuplicateJSONBeforeMutation(t *testing.T) {
	t.Parallel()
	for _, body := range []string{
		`{"expected_presentation_revision":1,"cover_image_url":"","cover_image_url":""}`,
		`{"expected_presentation_revision":1,"expected_presentation_revision":2,"cover_image_url":""}`,
		`{"expected_presentation_revision":1,"cover_image_url":"","\u0063over_image_url":""}`,
		`{"expected_presentation_revision":1,"detail_blocks":[{"type":"text","body":"one","body":"two"}]}`,
	} {
		t.Run(body, func(t *testing.T) {
			t.Parallel()
			called := false
			catalog := stubAdminCatalog{updateInstance: func(context.Context, xiangwanadmin.UpdateInstanceCommand) (activity.Instance, error) {
				called = true
				return activity.Instance{}, nil
			}}
			principal := xiangwanAdminPrincipalForTest()
			recorder := serveAdminCatalog(catalog, &principal, adminPatchRequest(t, apiUUID(151).String(), body, true))
			if recorder.Code != http.StatusBadRequest || called {
				t.Fatalf("ambiguous JSON status=%d mutation=%t, want 400 before service: %s", recorder.Code, called, strings.TrimSpace(recorder.Body.String()))
			}
		})
	}
}

func TestUniqueJSONBodyPreservesValidDataAndRejectsAmbiguity(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name  string
		body  string
		valid bool
	}{
		{"normal object", `{"title":"a","amount":9007199254740993}`, true},
		{"independent object keys", `{"items":[{"code":"a"},{"code":"b"}]}`, true},
		{"keys inside a string", `{"text":"{\"x\":1,\"x\":2}"}`, true},
		{"unicode key", `{"名字":"享玩"}`, true},
		{"null value", `{"empty":null}`, true},
		{"empty read remains EOF", ``, true},
		{"whitespace read remains EOF", " \n\t", true},
		{"equal repeated values", `{"a":1,"a":1}`, false},
		{"different repeated values", `{"a":1,"a":2}`, false},
		{"escaped key alias", `{"a":1,"\u0061":2}`, false},
		{"nested duplicate", `{"items":[{"a":1,"a":2}]}`, false},
		{"second document", `{"a":1}{"b":2}`, false},
		{"trailing null", `{"a":1}null`, false},
		{"incomplete object", `{"a":`, false},
		{"incomplete array", `{"a":[1`, false},
		{"invalid number", `{"a":01}`, false},
		{"bounded depth", strings.Repeat("[", 66) + "0" + strings.Repeat("]", 66), false},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got, err := io.ReadAll(uniqueJSONBody(strings.NewReader(test.body)))
			if test.valid {
				if err != nil || string(got) != test.body {
					t.Fatalf("valid JSON bytes changed: err=%v", err)
				}
			} else if err == nil {
				t.Fatal("ambiguous or malformed JSON was accepted")
			}
		})
	}
}

func TestUniqueJSONBodyRetainsHandlerSizeLimitAndStrictDecoder(t *testing.T) {
	t.Parallel()
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"a":"`+strings.Repeat("x", 256)+`"}`))
	_, err := io.ReadAll(uniqueJSONBody(http.MaxBytesReader(httptest.NewRecorder(), request.Body, 64)))
	var sizeError *http.MaxBytesError
	if !errors.As(err, &sizeError) || sizeError.Limit != 64 {
		t.Fatalf("size error lost: %v", err)
	}
	decoder := json.NewDecoder(uniqueJSONBody(strings.NewReader(`{"unexpected":1}`)))
	decoder.DisallowUnknownFields()
	var target struct {
		Expected int `json:"expected"`
	}
	if err := decoder.Decode(&target); err == nil {
		t.Fatal("unknown fields accepted after unique-key validation")
	}
}
