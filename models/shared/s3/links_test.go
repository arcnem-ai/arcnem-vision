package s3

import (
	"bytes"
	"encoding/json"
	"log"
	"strings"
	"testing"
)

const (
	object = "https://storage.example.com/bucket/a.png"
	signed = object + "?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=id&X-Amz-Signature=secret"
)

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

func TestRemoveAndUnsign(t *testing.T) {
	state := func(link string) map[string]any {
		return map[string]any{"id": "doc-1", "temp_url": link, "note": "after"}
	}
	for name, tc := range map[string]struct{ text, removed, unsigned string }{
		"plain":         {"see " + signed + " now", "see " + RemovedLink + " now", "see " + object + " now"},
		"download fail": {`Get "` + signed + `": refused`, `Get "` + RemovedLink + `": refused`, `Get "` + object + `": refused`},
		"JSON":          {mustJSON(t, state(signed)), mustJSON(t, state(RemovedLink)), mustJSON(t, state(object))},
		"JSON in JSON": {mustJSON(t, mustJSON(t, state(signed))), mustJSON(t, mustJSON(t, state(RemovedLink))),
			mustJSON(t, mustJSON(t, state(object)))},
		"escaped slash": {strings.ReplaceAll(mustJSON(t, state(signed)), "/", `\/`), mustJSON(t, state(RemovedLink)),
			strings.ReplaceAll(mustJSON(t, state(object)), "/", `\/`)},
		"Replicate": {`{"result":"https://replicate.delivery/x/out.png"}`, `{"result":"` + RemovedLink + `"}`,
			`{"result":"https://replicate.delivery/x/out.png"}`},
		"other link": {"Pay at https://example.com/pay?id=1&x=2", "Pay at https://example.com/pay?id=1&x=2",
			"Pay at https://example.com/pay?id=1&x=2"},
	} {
		if got := RemoveLinks(tc.text); got != tc.removed {
			t.Errorf("%s: Remove gave %s, want %s", name, got, tc.removed)
		}
		if got := UnsignLinks(tc.text); got != tc.unsigned {
			t.Errorf("%s: Unsign gave %s, want %s", name, got, tc.unsigned)
		}
	}
}

func TestLogWriterRemovesLinks(t *testing.T) {
	var out bytes.Buffer
	log.New(LogWriter(&out), "", 0).Printf("node_error err=%q", `Get "`+signed+`": refused`)
	if want := `node_error err="Get \"` + RemovedLink + `\": refused"` + "\n"; out.String() != want {
		t.Errorf("logged %s, want %s", out.String(), want)
	}
}

func TestRemoveAllLinks(t *testing.T) {
	text := `cannot open https://api.example.com/v1/files/1 or "` + signed + `"`
	if got, want := RemoveAllLinks(text), `cannot open `+RemovedLink+` or "`+RemovedLink+`"`; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}
