package tools

import (
	"context"
	"log"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
)

func publishDashboardDescriptionEvent(
	ctx context.Context,
	document dbmodels.Document,
	sourceDocumentID *string,
) {
	event := realtime.NewDashboardEvent(
		realtime.DashboardReasonDescriptionUpserted,
		document.OrganizationID,
	)
	event.DocumentID = document.ID
	if sourceDocumentID != nil {
		event.SourceDocumentID = *sourceDocumentID
	}

	if err := realtime.PublishDashboardEvent(ctx, event); err != nil {
		log.Printf(
			"dashboard realtime description_event_publish_failed document_id=%s err=%v",
			document.ID,
			err,
		)
	}
}

func publishDashboardSegmentationEvent(
	ctx context.Context,
	sourceDocument dbmodels.Document,
	segmentedDocumentID string,
) {
	event := realtime.NewDashboardEvent(
		realtime.DashboardReasonSegmentationCreated,
		sourceDocument.OrganizationID,
	)
	event.SourceDocumentID = sourceDocument.ID
	event.SegmentedDocumentID = segmentedDocumentID

	if err := realtime.PublishDashboardEvent(ctx, event); err != nil {
		log.Printf(
			"dashboard realtime segmentation_event_publish_failed source_document_id=%s segmented_document_id=%s err=%v",
			sourceDocument.ID,
			segmentedDocumentID,
			err,
		)
	}
}

func publishDashboardOCREvent(
	ctx context.Context,
	document dbmodels.Document,
) {
	event := realtime.NewDashboardEvent(
		realtime.DashboardReasonOCRCreated,
		document.OrganizationID,
	)
	event.DocumentID = document.ID

	if err := realtime.PublishDashboardEvent(ctx, event); err != nil {
		log.Printf(
			"dashboard realtime ocr_event_publish_failed document_id=%s err=%v",
			document.ID,
			err,
		)
	}
}
