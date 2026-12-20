package xiangwanapi

import (
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// ServeContent removes Cache-Control when it produces a range/seek error.
// Keep private/revocable objects uncacheable on that path, and never apply an
// immutable object's success cache policy to an error response.
func serveMediaContent(c *gin.Context, name string, content io.ReadSeeker) {
	cache := c.Writer.Header().Get("Cache-Control")
	if !strings.Contains(strings.ToLower(cache), "no-store") {
		cache = "no-store"
	}
	http.ServeContent(mediaContentWriter{ResponseWriter: c.Writer, errorCache: cache}, c.Request, name, time.Time{}, content)
}

type mediaContentWriter struct {
	http.ResponseWriter
	errorCache string
}

func (writer mediaContentWriter) WriteHeader(status int) {
	if status >= http.StatusBadRequest {
		writer.Header().Set("Cache-Control", writer.errorCache)
	}
	writer.ResponseWriter.WriteHeader(status)
}
