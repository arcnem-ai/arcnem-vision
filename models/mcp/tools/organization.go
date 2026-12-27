package tools

import (
	"context"
	"errors"
	"fmt"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

type organizationKey struct{}

// WithOrganization gives the tools the organization that the caller signed, and
// refuses a tool call without one. No argument of a tool names the organization.
func WithOrganization(token internalauth.Token) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if call, ok := req.(*mcp.CallToolRequest); ok {
				signed, _ := call.Params.Meta[internalauth.OrganizationMeta].(string)
				organizationID, err := token.Organization(signed)
				if err != nil {
					return nil, err
				}
				ctx = context.WithValue(ctx, organizationKey{}, organizationID)
			}
			return next(ctx, method, req)
		}
	}
}

func organizationOf(ctx context.Context) (string, error) {
	organizationID, _ := ctx.Value(organizationKey{}).(string)
	if organizationID == "" {
		return "", errors.New("the tool call has no organization")
	}
	return organizationID, nil
}

// scopeOfCaller limits a scope to the organization of the caller.
func scopeOfCaller(ctx context.Context, scope ChatDocumentScope) (ChatDocumentScope, error) {
	organizationID, err := organizationOf(ctx)
	scope.OrganizationID = organizationID
	return scope, err
}

// findDocument loads a document of the caller's organization.
func findDocument(ctx context.Context, db *gorm.DB, documentID string) (*dbmodels.Document, error) {
	organizationID, err := organizationOf(ctx)
	if err != nil {
		return nil, err
	}
	var document dbmodels.Document
	if err := db.WithContext(ctx).Where("id = ? AND organization_id = ?", documentID, organizationID).First(&document).Error; err != nil {
		return nil, fmt.Errorf("failed to load document %s: %w", documentID, err)
	}
	return &document, nil
}

// findDescriptionDocument loads the document of a description, if it is one of
// the caller's organization.
func findDescriptionDocument(ctx context.Context, db *gorm.DB, descriptionID string) (*dbmodels.Document, error) {
	var documentIDs []string
	if err := db.WithContext(ctx).Raw("SELECT document_id FROM document_descriptions WHERE id = ?", descriptionID).Scan(&documentIDs).Error; err != nil {
		return nil, fmt.Errorf("failed to load description %s: %w", descriptionID, err)
	}
	if len(documentIDs) == 0 {
		return nil, fmt.Errorf("failed to load description %s: %w", descriptionID, gorm.ErrRecordNotFound)
	}
	return findDocument(ctx, db, documentIDs[0])
}
