package realtime

import (
	"context"
	"time"
)

// Claim says whether the caller is the first to name key within ttl, so that only
// one of many processes does a thing.
func Claim(ctx context.Context, key string, ttl time.Duration) (bool, error) {
	client, err := getRedisClient()
	if err != nil {
		return false, err
	}
	return client.SetNX(ctx, key, "1", ttl).Result()
}

// Release gives a claim back, because the thing was not done.
func Release(ctx context.Context, key string) error {
	client, err := getRedisClient()
	if err != nil {
		return err
	}
	return client.Del(ctx, key).Err()
}
