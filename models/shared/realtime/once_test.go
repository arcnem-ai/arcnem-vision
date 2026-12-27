package realtime

import (
	"os"
	"testing"
	"time"
)

func TestOnlyTheFirstClaimWins(t *testing.T) {
	url := os.Getenv("TEST_REDIS_URL")
	if url == "" {
		t.Skip("TEST_REDIS_URL is not set")
	}
	t.Setenv("REDIS_URL", url)
	key := "test-claim:" + t.Name() + time.Now().Format(time.RFC3339Nano)
	for i, want := range []bool{true, false} {
		if got, err := Claim(t.Context(), key, time.Minute); err != nil || got != want {
			t.Fatalf("claim %d = %v, %v, want %v", i+1, got, err, want)
		}
	}
	if err := Release(t.Context(), key); err != nil {
		t.Fatal(err)
	}
	if got, err := Claim(t.Context(), key, time.Second); err != nil || !got {
		t.Fatalf("a released claim = %v, %v", got, err)
	}
}
