package internalauth

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

const testToken = Token("0123456789abcdef0123456789abcdef")

func TestLoadTokenRefusesAMissingOrShortToken(t *testing.T) {
	for value, ok := range map[string]bool{"": false, "short": false, string(testToken): true} {
		t.Setenv("MCP_INTERNAL_TOKEN", value)
		if _, err := LoadToken(); (err == nil) != ok {
			t.Errorf("a token of %d characters: %v", len(value), err)
		}
	}
}

// The example files of the agents and the MCP service hold the public value.
func TestLoadTokenRefusesTheExampleOutsideLocalDevelopment(t *testing.T) {
	for _, file := range []string{"../../agents/.env.example", "../../agents/.env.docker.example", "../../mcp/.env.example", "../../mcp/.env.docker.example"} {
		content, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		_, rest, _ := strings.Cut(string(content), "\nMCP_INTERNAL_TOKEN=")
		example, _, _ := strings.Cut(rest, "\n")
		for environment, ok := range map[string]bool{"": true, "local": true, "production": false, "staging": false} {
			t.Setenv("ENVIRONMENT", environment)
			t.Setenv("MCP_INTERNAL_TOKEN", example)
			if _, err := LoadToken(); (err == nil) != ok {
				t.Errorf("%s with ENVIRONMENT=%q: %v", file, environment, err)
			}
			t.Setenv("MCP_INTERNAL_TOKEN", string(testToken))
			if _, err := LoadToken(); err != nil {
				t.Errorf("a token of its own with ENVIRONMENT=%q: %v", environment, err)
			}
		}
	}
}

func TestRequireAnswersOnlyWithTheToken(t *testing.T) {
	handler := testToken.Require(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	for header, want := range map[string]int{
		"":                                http.StatusUnauthorized,
		"Bearer ":                         http.StatusUnauthorized,
		string(testToken):                 http.StatusUnauthorized,
		"Bearer " + string(testToken):     http.StatusOK,
		"Bearer " + string(testToken)[1:]: http.StatusUnauthorized,
	} {
		request := httptest.NewRequest(http.MethodPost, "/", nil)
		request.Header.Set("Authorization", header)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != want {
			t.Errorf("header of %d characters: status %d, want %d", len(header), response.Code, want)
		}
	}
}

func TestOrganizationAcceptsOnlyItsOwnSignature(t *testing.T) {
	signed := testToken.SignOrganization("org-1")
	// The API's test has the same value, so both sides sign alike.
	if want := "org-1.af9df84b096d25ff4ed49aadb15eea0b5e9c8598b57a11040adb2d6238cda8d7"; signed != want {
		t.Errorf("signed %s, want %s", signed, want)
	}
	if got, err := testToken.Organization(signed); err != nil || got != "org-1" {
		t.Fatalf("got %q, %v", got, err)
	}
	other := Token("another-token-another-token-another")
	for name, value := range map[string]string{
		"empty":           "",
		"no signature":    "org-1",
		"empty signature": "org-1.",
		"other org":       strings.Replace(signed, "org-1", "org-2", 1),
		"other token":     other.SignOrganization("org-1"),
		"no organization": testToken.SignOrganization(""),
	} {
		if got, err := testToken.Organization(value); err == nil {
			t.Errorf("%s: accepted as %q", name, got)
		}
	}
}
