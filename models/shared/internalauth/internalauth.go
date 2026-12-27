// Package internalauth is the lock between Arcnem Vision's own services. A caller
// of the internal MCP service sends the shared token with each request, and with
// each tool call the organization that it works for, signed with that token. The
// API does the same in server/packages/api/src/clients/internalMcpAuth.ts.
package internalauth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
)

// OrganizationMeta is the _meta field of a tool call with the signed organization.
const OrganizationMeta = "arcnem-vision/organization"

const (
	tokenSetting   = "MCP_INTERNAL_TOKEN"
	minTokenLength = 32
	// exampleToken is the public value in the .env examples. The API refuses the
	// same in server/packages/api/src/env/localOnlySettings.ts.
	exampleToken = "local-development-only-mcp-internal-token"
)

// Token is the secret that the services share.
type Token string

// LoadToken reads the token. A service must not start without it, nor with the
// example value unless ENVIRONMENT is unset (a .env file) or "local" (Docker).
func LoadToken() (Token, error) {
	token := os.Getenv(tokenSetting)
	if len(token) < minTokenLength {
		return "", fmt.Errorf("%s must be set to at least %d characters", tokenSetting, minTokenLength)
	}
	if environment := os.Getenv("ENVIRONMENT"); token == exampleToken && environment != "" && environment != "local" {
		return "", fmt.Errorf("%s has the public example value, which is only for local development (ENVIRONMENT is %q): set the value that openssl rand -hex 32 makes, or ENVIRONMENT=local on your own machine", tokenSetting, environment)
	}
	return Token(token), nil
}

// Authorize adds the token to a request.
func (t Token) Authorize(header http.Header) {
	header.Set("Authorization", "Bearer "+string(t))
}

// Require answers 401 to a request without the token.
func (t Token) Require(next http.Handler) http.Handler {
	want := sha256.Sum256([]byte("Bearer " + string(t)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := sha256.Sum256([]byte(r.Header.Get("Authorization")))
		if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// SignOrganization returns the organization with its signature.
func (t Token) SignOrganization(organizationID string) string {
	return organizationID + "." + hex.EncodeToString(t.signature(organizationID))
}

// Organization returns the organization of a signed value.
func (t Token) Organization(signed string) (string, error) {
	organizationID, signature, _ := strings.Cut(signed, ".")
	got, err := hex.DecodeString(signature)
	if err != nil || organizationID == "" || !hmac.Equal(got, t.signature(organizationID)) {
		return "", errors.New("the organization of the call is not signed")
	}
	return organizationID, nil
}

func (t Token) signature(organizationID string) []byte {
	mac := hmac.New(sha256.New, []byte(t))
	mac.Write([]byte("organization:" + organizationID))
	return mac.Sum(nil)
}
