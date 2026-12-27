package jobs

import (
	"os"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
)

// No storage runs in these tests, so every download uses up its attempts.
func TestMain(m *testing.M) {
	retry.Default.Delay = time.Millisecond
	os.Exit(m.Run())
}
