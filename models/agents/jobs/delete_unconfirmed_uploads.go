package jobs

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/inngest/inngestgo"
	"github.com/inngest/inngestgo/step"
	"gorm.io/gorm"
)

const (
	unconfirmedUploadSchedule = "17 * * * *"

	// unconfirmedUploadAge is how long a client has to confirm an upload. Its link
	// ends after minutes, so nothing is still being sent.
	unconfirmedUploadAge = 24 * time.Hour

	// maxUploadsPerSweep bounds one sweep; the next one takes the rest.
	maxUploadsPerSweep = 500

	// incomingPrefix is where an upload link writes. A confirmed picture is copied
	// from there to its object key. INCOMING_PREFIX in the API's
	// constants/uploads.ts must be the same.
	incomingPrefix = "incoming/"
)

// unconfirmedUploads selects the uploads that no document came from.
const unconfirmedUploads = `status = 'issued' AND created_at < now() - make_interval(secs => ?)
	AND NOT EXISTS (SELECT 1 FROM documents
		WHERE documents.bucket = presigned_uploads.bucket AND documents.object_key = presigned_uploads.object_key)`

// DeleteUnconfirmedUploads deletes the uploads that were not confirmed within a
// day, and everything that old in the place where upload links write.
func DeleteUnconfirmedUploads(ctx context.Context, _ inngestgo.Input[map[string]any]) (any, error) {
	db, ok := GetDBClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("db not found in context"))
	}
	s3Client, ok := GetS3Client(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("s3 not found in context"))
	}
	uploads, err := step.Run(ctx, "delete-unconfirmed-uploads", func(ctx context.Context) (int, error) {
		return deleteUnconfirmedUploads(ctx, db, s3Client)
	})
	if err != nil {
		return nil, err
	}
	objects, err := step.Run(ctx, "delete-old-incoming-objects", func(ctx context.Context) (int, error) {
		return s3Client.DeleteOlderThan(ctx, incomingPrefix, time.Now().Add(-unconfirmedUploadAge), maxUploadsPerSweep)
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"uploads": uploads, "incoming_objects": objects}, nil
}

func deleteUnconfirmedUploads(ctx context.Context, db *gorm.DB, s3Client *clients.S3Client) (int, error) {
	var ids []string
	if err := db.WithContext(ctx).Raw(
		"SELECT id::text FROM presigned_uploads WHERE "+unconfirmedUploads+" ORDER BY created_at LIMIT ?",
		unconfirmedUploadAge.Seconds(), maxUploadsPerSweep,
	).Scan(&ids).Error; err != nil {
		return 0, fmt.Errorf("find unconfirmed uploads: %w", err)
	}
	deleted := 0
	var failures []error
	for _, id := range ids {
		// The deleted row stays locked until its object is gone, so a confirmation
		// at this moment waits and then finds no upload. When the storage fails, the
		// row comes back for the next sweep.
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			var uploads []struct{ Bucket, ObjectKey string }
			if err := tx.Raw(
				"DELETE FROM presigned_uploads WHERE id = ? AND "+unconfirmedUploads+" RETURNING bucket, object_key",
				id, unconfirmedUploadAge.Seconds(),
			).Scan(&uploads).Error; err != nil {
				return err
			}
			for _, upload := range uploads {
				if err := s3Client.Delete(ctx, upload.Bucket, upload.ObjectKey); err != nil {
					return err
				}
				deleted++
			}
			return nil
		})
		if err != nil {
			// One upload that cannot be deleted must not keep the others.
			failures = append(failures, fmt.Errorf("delete unconfirmed upload %s: %w", id, err))
		}
	}
	return deleted, errors.Join(failures...)
}
