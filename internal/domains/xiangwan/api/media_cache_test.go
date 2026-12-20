package xiangwanapi

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wzyhn/xiangwanai/internal/capabilities/storage/publicobject"
	"github.com/gin-gonic/gin"
)

func TestMediaRangeResponsesPreserveCacheBoundaries(t *testing.T) {
	grant := knownPublicMediaGrant()
	payload := []byte("pngbytes")
	cover, _ := newCoverImageTestHandler(t)
	filename, err := cover.store.Save(payload, ".png")
	if err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"published", "private_preview", "immutable_cover"} {
		for _, byteRange := range []string{"", "bytes=1-3", "bytes=invalid", "bytes=900-999"} {
			t.Run(target+"/"+byteRange, func(t *testing.T) {
				request := httptest.NewRequest(http.MethodGet, "/", nil)
				request.Header.Set("Range", byteRange)
				result := httptest.NewRecorder()
				switch target {
				case "published":
					engine := gin.New()
					engine.Use(func(c *gin.Context) { c.Header("Cache-Control", "no-store") })
					NewPublicMediaHandler(&fakePublicMediaApplication{open: func() (*PublicMedia, error) {
						return &PublicMedia{Grant: grant, Object: &publicobject.Object{
							FileID: grant.FileID, MIME: grant.MIME, DetectedMIME: grant.MIME,
							Size: int64(len(payload)), Content: bytes.NewReader(payload), Closer: io.NopCloser(bytes.NewReader(nil)),
						}}, nil
					}}).RegisterRoutes(engine.Group("/api/v1/xiangwan"))
					request.URL.Path = PublicMediaPath(grant.RelationID, grant.BlockID, grant.FileID)
					engine.ServeHTTP(result, request)
				case "private_preview":
					request.URL.Path = "/api/v1/xiangwan/admin/media-upload-intents/" + apiUUID(240).String() + "/preview"
					result = serveReviewMediaUpload(&reviewMediaUploadStub{}, request)
				case "immutable_cover":
					context, _ := gin.CreateTestContext(result)
					context.Request = request
					context.Params = gin.Params{{Key: "filename", Value: filename}}
					cover.Get(context)
				}
				wantStatus := http.StatusOK
				if byteRange != "" {
					wantStatus = http.StatusPartialContent
				}
				if byteRange == "bytes=invalid" || byteRange == "bytes=900-999" {
					wantStatus = http.StatusRequestedRangeNotSatisfiable
				}
				if result.Code != wantStatus {
					t.Fatalf("status=%d, want=%d", result.Code, wantStatus)
				}
				cache := result.Header().Get("Cache-Control")
				if target == "immutable_cover" && wantStatus < 400 {
					if !strings.Contains(cache, "immutable") {
						t.Fatalf("successful immutable object lost cache policy: %q", cache)
					}
				} else if !strings.Contains(cache, "no-store") || strings.Contains(cache, "immutable") {
					t.Fatalf("media response status=%d lost its cache boundary: %q", result.Code, cache)
				}
				if target == "private_preview" && cache != "private, no-store" {
					t.Fatalf("private preview cache=%q", cache)
				}
			})
		}
	}
}
