package tools

import (
	"errors"
	"fmt"
	"strings"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func normalizeModelVersion(version string) string {
	return strings.TrimSpace(version)
}

// findModelByIdentity finds a model's record for one job. The same model can have
// another record for another job, such as chat and decision.
func findModelByIdentity(db *gorm.DB, provider string, name string, version string, modelType string) (*dbmodels.Model, error) {
	normalizedProvider := strings.TrimSpace(provider)
	normalizedName := strings.TrimSpace(name)
	normalizedVersion := normalizeModelVersion(version)

	var model dbmodels.Model
	if err := db.Where(
		"provider = ? AND name = ? AND version = ? AND type = ?",
		normalizedProvider,
		normalizedName,
		normalizedVersion,
		modelType,
	).First(&model).Error; err != nil {
		return nil, fmt.Errorf(
			"failed to find %s model %s/%s version=%q in db: %w",
			modelType,
			normalizedProvider,
			normalizedName,
			normalizedVersion,
			err,
		)
	}

	return &model, nil
}

// findEmbeddingModel finds the model that a call names, or CLIP when it names
// none.
func findEmbeddingModel(db *gorm.DB, input EmbeddingModelInput) (*dbmodels.Model, error) {
	provider, name := strings.TrimSpace(input.ModelProvider), strings.TrimSpace(input.ModelName)
	version := normalizeModelVersion(input.ModelVersion)
	switch {
	case provider == "" && name == "" && version == "":
		provider, name = "REPLICATE", "openai/clip"
	case provider == "" || name == "":
		return nil, errors.New("model_provider and model_name choose the embedding model together; leave out both, and model_version, to use CLIP")
	}
	model, err := findModelByIdentity(db, provider, name, version, "embedding")
	if err != nil {
		return nil, err
	}
	if model.EmbeddingDim == nil {
		return nil, fmt.Errorf("model %s/%s has no embedding_dim", model.Provider, model.Name)
	}
	return model, nil
}

// ensureModelByIdentity finds a model's record, and adds it when it is missing.
func ensureModelByIdentity(
	db *gorm.DB,
	provider string,
	name string,
	version string,
	modelType string,
	embeddingDim *int32,
) (*dbmodels.Model, error) {
	model, err := findModelByIdentity(db, provider, name, version, modelType)
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return model, err
	}

	normalizedProvider := strings.TrimSpace(provider)
	normalizedName := strings.TrimSpace(name)
	normalizedVersion := normalizeModelVersion(version)

	record := dbmodels.Model{
		Provider:     normalizedProvider,
		Name:         normalizedName,
		Version:      normalizedVersion,
		Type:         &modelType,
		EmbeddingDim: embeddingDim,
		Config:       "{}",
	}

	if err := db.Clauses(clause.OnConflict{
		Columns: []clause.Column{
			{Name: "provider"},
			{Name: "name"},
			{Name: "version"},
			{Name: "type"},
		},
		DoNothing: true,
	}).Create(&record).Error; err != nil {
		return nil, fmt.Errorf(
			"failed to ensure model %s/%s version=%q: %w",
			normalizedProvider,
			normalizedName,
			normalizedVersion,
			err,
		)
	}

	return findModelByIdentity(db, normalizedProvider, normalizedName, normalizedVersion, modelType)
}
