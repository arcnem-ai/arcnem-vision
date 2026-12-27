package jobs

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// Every upload has an object at its own key, and some also in the incoming place.
func TestUnconfirmedUploadsAreDeletedAfterADayPostgres(t *testing.T) {
	day, minute := 25*time.Hour, time.Minute
	objects := map[string]time.Duration{
		"old.png": day, "new.png": minute, "verified.png": day, "a.png": day,
		"incoming/old.png": day, "incoming/new.png": minute, "incoming/verified.png": day,
	}
	refuse := ""
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.URL.Path, "/bucket/")
		if r.Method == http.MethodDelete {
			if key == refuse {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			delete(objects, key)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		prefix := r.URL.Query().Get("prefix")
		fmt.Fprint(w, `<ListBucketResult><IsTruncated>false</IsTruncated>`)
		for key, age := range objects {
			if strings.HasPrefix(key, prefix) {
				fmt.Fprintf(w, `<Contents><Key>%s</Key><LastModified>%s</LastModified></Contents>`, key, time.Now().Add(-age).UTC().Format(time.RFC3339))
			}
		}
		fmt.Fprint(w, `</ListBucketResult>`)
	}))
	defer storage.Close()
	t.Setenv("S3_USE_PATH_STYLE", "true")
	storageEndpoint = storage.URL
	defer func() { storageEndpoint = defaultStorageEndpoint }()
	l := newLifecycle(t)
	// a.png is the key of the lifecycle's document, so its picture is in use.
	for key, row := range map[string]struct {
		status string
		age    time.Duration
	}{"old.png": {"issued", day}, "new.png": {"issued", minute}, "verified.png": {"verified", day}, "a.png": {"issued", day}} {
		mustExec(t, l.db, `INSERT INTO presigned_uploads (bucket, object_key, organization_id, project_id, status, created_at)
			VALUES ('bucket', ?, ?, ?, ?, now() - make_interval(secs => ?))`, key, lifecycleOrg, lifecycleProject, row.status, row.age.Seconds())
	}
	sweep := func() {
		t.Helper()
		l.start("delete-unconfirmed-uploads", map[string]any{"name": "inngest/scheduled.timer", "data": map[string]any{}}).finish(t)
	}
	uploads := func() []string {
		t.Helper()
		var keys []string
		if err := l.db.Raw("SELECT object_key FROM presigned_uploads ORDER BY object_key").Scan(&keys).Error; err != nil {
			t.Fatal(err)
		}
		return keys
	}

	refuse = "old.png"
	sweep()
	if got := uploads(); !slices.Contains(got, "old.png") {
		t.Fatalf("the upload was forgotten while its object is still there: %v", got)
	}

	refuse = ""
	sweep()
	if got, want := uploads(), []string{"a.png", "new.png", "verified.png"}; !slices.Equal(got, want) {
		t.Errorf("uploads %v, want %v", got, want)
	}
	var left []string
	for key := range objects {
		left = append(left, key)
	}
	slices.Sort(left)
	if want := []string{"a.png", "incoming/new.png", "new.png", "verified.png"}; !slices.Equal(left, want) {
		t.Errorf("objects %v, want %v", left, want)
	}
}
