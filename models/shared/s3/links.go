package s3

import (
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"strings"
)

// RemovedLink replaces a link that must not be read.
const RemovedLink = "[link removed]"

// linkPattern matches a link in plain text and in JSON, where & can be written
// as \u0026 and / as \/. Text can hold JSON inside JSON, so more than one
// backslash is allowed.
var linkPattern = regexp.MustCompile(`(?i)https?:(?:/|\\+/){2}(?:[^\s"'<>\\]|\\+u[0-9a-f]{4}|\\+/)+`)

func isSigned(link string) bool {
	return strings.Contains(strings.ToLower(link), "x-amz-")
}

// RemoveLinks takes out links that open a document without a login: signed storage
// links, and Replicate's links to its output. Other links, such as one that OCR
// read in a document, stay.
func RemoveLinks(text string) string {
	return linkPattern.ReplaceAllStringFunc(text, func(link string) string {
		if isSigned(link) || strings.Contains(strings.ToLower(link), "replicate.delivery") {
			return RemovedLink
		}
		return link
	})
}

// RemoveAllLinks takes out every link. Use it for text that another service
// wrote about a request, such as an error.
func RemoveAllLinks(text string) string {
	return linkPattern.ReplaceAllString(text, RemovedLink)
}

// UnsignLinks takes the query with the signature off every signed storage link, so
// the link still names its object but does not open it. JSON stays valid JSON.
func UnsignLinks(text string) string {
	return linkPattern.ReplaceAllStringFunc(text, func(link string) string {
		if !isSigned(link) {
			return link
		}
		object, _, found := strings.Cut(link, "?")
		if !found {
			return RemovedLink
		}
		return object
	})
}

type downloadError struct {
	text  string
	cause error
}

func (e *downloadError) Error() string { return e.text }
func (e *downloadError) Unwrap() error { return e.cause }

// DownloadError describes a failed download of rawURL by its host. The errors
// of net/http and net/url quote the whole link, also one from a redirect.
func DownloadError(rawURL string, err error) error {
	cause := err
	for urlErr := (*url.Error)(nil); errors.As(cause, &urlErr); {
		cause = urlErr.Err
	}
	text := RemoveAllLinks(fmt.Sprint(cause))
	if parsed, parseErr := url.Parse(strings.TrimSpace(rawURL)); parseErr == nil && parsed.Host != "" {
		text = "from " + parsed.Host + ": " + text
	}
	return &downloadError{text: text, cause: cause}
}

type logWriter struct{ out io.Writer }

// LogWriter removes the links from everything written to out. The log package
// writes each message with one call, so no link is split.
func LogWriter(out io.Writer) io.Writer { return logWriter{out} }

func (w logWriter) Write(message []byte) (int, error) {
	if _, err := io.WriteString(w.out, RemoveLinks(string(message))); err != nil {
		return 0, err
	}
	return len(message), nil
}
