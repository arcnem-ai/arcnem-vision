package jobs

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// clockPresigner signs at the time its clock shows and returns a URL that
// records when it was signed and when it expires.
type clockPresigner struct {
	now   time.Time
	calls int
	err   error
}

func (p *clockPresigner) PresignDownload(_ context.Context, bucket string, key string, expiresIn time.Duration) (string, error) {
	p.calls++
	if p.err != nil {
		return "", p.err
	}
	return fmt.Sprintf(
		"https://storage.example.com/%s/%s?signed=%d&expires=%d",
		bucket, key, p.now.Unix(), p.now.Add(expiresIn).Unix(),
	), nil
}

func urlExpiry(t *testing.T, raw string) time.Time {
	t.Helper()
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse url %q: %v", raw, err)
	}
	var unix int64
	if _, err := fmt.Sscan(parsed.Query().Get("expires"), &unix); err != nil {
		t.Fatalf("url %q has no expiry: %v", raw, err)
	}
	return time.Unix(unix, 0)
}

func testDocument(id string) *dbmodels.Document {
	return &dbmodels.Document{
		ID:             id,
		Bucket:         "bucket",
		ObjectKey:      "uploads/" + id + ".png",
		ContentType:    "image/png",
		OrganizationID: "org-1",
		ProjectID:      "project-1",
		CreatedAt:      time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC),
	}
}

// A run whose run-graph step starts long after the function started (because
// it waited for the organization's concurrency slot) must get a URL that is
// valid when the graph starts, not one made when the function started.
func TestUploadInitialStatePresignsWhenRunGraphStarts(t *testing.T) {
	functionStart := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	runGraphStart := functionStart.Add(45 * time.Minute)
	presigner := &clockPresigner{now: runGraphStart}

	state, err := uploadInitialState(context.Background(), presigner, testDocument("doc-1"))
	if err != nil {
		t.Fatal(err)
	}
	if state["document_id"] != "doc-1" {
		t.Fatalf("document_id = %v", state["document_id"])
	}
	tempURL, _ := state["temp_url"].(string)
	if expiry := urlExpiry(t, tempURL); !expiry.Equal(runGraphStart.Add(documentURLTTL)) {
		t.Fatalf("url expires at %s, want %s", expiry, runGraphStart.Add(documentURLTTL))
	}
}

func TestWorkflowDocumentsStatePresignsEveryDocumentWhenRunGraphStarts(t *testing.T) {
	runGraphStart := time.Date(2026, 12, 19, 13, 0, 0, 0, time.UTC)
	presigner := &clockPresigner{now: runGraphStart}

	ids, documents, err := workflowDocumentsState(
		context.Background(),
		presigner,
		[]*dbmodels.Document{testDocument("doc-1"), testDocument("doc-2")},
	)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(ids, ",") != "doc-1,doc-2" || len(documents) != 2 || presigner.calls != 2 {
		t.Fatalf("ids=%v documents=%d calls=%d", ids, len(documents), presigner.calls)
	}
	for _, document := range documents {
		tempURL, _ := document["temp_url"].(string)
		if expiry := urlExpiry(t, tempURL); !expiry.Equal(runGraphStart.Add(documentURLTTL)) {
			t.Fatalf("document %v url expires at %s", document["id"], expiry)
		}
		if document["created_at"] != "2026-12-19T12:00:00Z" || document["organization_id"] != "org-1" {
			t.Fatalf("unexpected document entry: %#v", document)
		}
	}
}

func TestDocumentStatePresignErrorNamesDocument(t *testing.T) {
	presigner := &clockPresigner{err: errors.New("signing failed")}

	if _, err := uploadInitialState(context.Background(), presigner, testDocument("doc-1")); err == nil || !strings.Contains(err.Error(), "doc-1") {
		t.Fatalf("upload error = %v", err)
	}
	if _, _, err := workflowDocumentsState(context.Background(), presigner, []*dbmodels.Document{testDocument("doc-2")}); err == nil || !strings.Contains(err.Error(), "doc-2") {
		t.Fatalf("workflow error = %v", err)
	}
}

// The real S3 client signs at call time with the 15-minute lifetime, so a
// state built when run-graph starts carries a URL that starts its lifetime then.
func TestUploadInitialStateWithS3ClientSignsAtCallTime(t *testing.T) {
	for key, value := range map[string]string{
		"S3_ACCESS_KEY_ID": "test", "S3_SECRET_ACCESS_KEY": "test", "S3_BUCKET": "bucket",
		"S3_ENDPOINT": "https://storage.example.com", "S3_REGION": "auto", "S3_USE_PATH_STYLE": "true",
	} {
		t.Setenv(key, value)
	}
	s3Client, err := clients.NewS3Client(context.Background())
	if err != nil {
		t.Fatal(err)
	}

	before := time.Now().UTC().Add(-time.Second).Truncate(time.Second)
	state, err := uploadInitialState(context.Background(), s3Client, testDocument("doc-1"))
	if err != nil {
		t.Fatal(err)
	}
	after := time.Now().UTC().Add(time.Second)

	parsed, err := url.Parse(state["temp_url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	signedAt, err := time.Parse("20060102T150405Z", parsed.Query().Get("X-Amz-Date"))
	if err != nil {
		t.Fatalf("url has no X-Amz-Date: %v", err)
	}
	if signedAt.Before(before) || signedAt.After(after) {
		t.Fatalf("url signed at %s, want between %s and %s", signedAt, before, after)
	}
	if got := parsed.Query().Get("X-Amz-Expires"); got != "900" {
		t.Fatalf("X-Amz-Expires = %q, want 900", got)
	}
}
