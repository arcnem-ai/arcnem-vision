package tools

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

// newDeletionRecorder is a storage that accepts every deletion and lists them.
func newDeletionRecorder(t *testing.T) (*shareds3.S3Client, func() []string) {
	t.Helper()
	var mutex sync.Mutex
	var deleted []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			t.Errorf("unexpected storage request %s %s", r.Method, r.URL.Path)
		}
		mutex.Lock()
		defer mutex.Unlock()
		deleted = append(deleted, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(server.Close)
	for name, value := range map[string]string{
		"S3_ACCESS_KEY_ID": "test", "S3_SECRET_ACCESS_KEY": "test", "S3_BUCKET": "test",
		"S3_ENDPOINT": server.URL, "S3_REGION": "auto", "S3_USE_PATH_STYLE": "true",
	} {
		t.Setenv(name, value)
	}
	client, err := shareds3.NewS3Client(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return client, func() []string {
		mutex.Lock()
		defer mutex.Unlock()
		return slices.Clone(deleted)
	}
}

func TestMaskWithoutItsSegmentationLeavesTheStoragePostgres(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	storage, deleted := newDeletionRecorder(t)
	key := "run:step"
	store := func(ctx context.Context, model string, objectKey string) (*dbmodels.DocumentSegmentation, error) {
		return storeSegmentation(ctx, db, storage, &dbmodels.DocumentSegmentation{
			SourceDocumentID: testDocumentID(1), ModelID: model, Input: "{}", Result: "{}", IdempotencyKey: &key,
		}, &dbmodels.Document{
			Bucket: "test", ObjectKey: objectKey, ContentType: "image/png", Etag: objectKey, SizeBytes: 1,
			LastModifiedAt: time.Now(), Visibility: "org", OrganizationID: testOrgID, ProjectID: testProjectID,
		})
	}

	first, err := store(context.Background(), testChatModel, "first.png")
	if err != nil {
		t.Fatal(err)
	}
	if got := deleted(); len(got) != 0 {
		t.Fatalf("a saved mask was deleted: %v", got)
	}

	// As after a save whose answer got lost on the way.
	if err := deleteUnsavedMask(context.Background(), db, storage, &dbmodels.Document{Bucket: "test", ObjectKey: "first.png"}); err != nil {
		t.Fatal(err)
	}
	if got := deleted(); len(got) != 0 {
		t.Fatalf("a mask that a document names was deleted: %v", got)
	}

	// The caller of the call that lost may be gone already.
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	second, err := store(gone, testChatModel, "second.png")
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID {
		t.Fatalf("the call that lost got segmentation %s, want %s", second.ID, first.ID)
	}
	if got := deleted(); !slices.Equal(got, []string{"/test/second.png"}) {
		t.Fatalf("deleted %v, want the mask of the call that lost", got)
	}

	key = "run:other-step"
	if _, err := store(context.Background(), "019f0005-0000-7000-8000-00000000dead", "refused.png"); err == nil {
		t.Fatal("a segmentation of an unknown model was saved")
	}
	if got := deleted(); !slices.Equal(got, []string{"/test/second.png", "/test/refused.png"}) {
		t.Fatalf("deleted %v, want also the mask that was refused", got)
	}
}
