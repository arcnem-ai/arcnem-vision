package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/gin-gonic/gin"
)

// Inngest and the health probe call all day, so only a call that failed is logged.
func TestRouterLogsOnlyFailedCallsOfInngestAndHealth(t *testing.T) {
	var logged bytes.Buffer
	previous := gin.DefaultWriter
	gin.DefaultWriter = &logged
	t.Cleanup(func() { gin.DefaultWriter = previous })

	router := newRouter()
	router.POST(clients.InngestServePath, func(c *gin.Context) {
		status := http.StatusOK
		if c.Query("fail") != "" {
			status = http.StatusInternalServerError
		}
		c.Status(status)
	})
	call := func(method, target string) string {
		logged.Reset()
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, target, nil))
		return logged.String()
	}

	for _, quiet := range [][2]string{{"GET", "/health"}, {"POST", clients.InngestServePath + "?fnId=a"}} {
		if line := call(quiet[0], quiet[1]); line != "" {
			t.Errorf("%s %s was logged: %s", quiet[0], quiet[1], line)
		}
	}
	for _, told := range [][2]string{{"POST", clients.InngestServePath + "?fail=1"}, {"GET", "/elsewhere"}} {
		if line := call(told[0], told[1]); !strings.Contains(line, told[0]) {
			t.Errorf("%s %s was not logged", told[0], told[1])
		}
	}
}
