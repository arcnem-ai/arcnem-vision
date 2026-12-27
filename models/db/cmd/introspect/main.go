package main

import (
	"fmt"
	"log"
	"os"

	"github.com/arcnem-ai/arcnem-vision/models/shared/env"
	"gorm.io/driver/postgres"
	"gorm.io/gen"
	"gorm.io/gorm"
)

const modelsDir = "./gen/models"

// tables are the ones that the agents and MCP services read or write through
// the generated models. Add a table here when Go code needs its model.
var tables = []string{
	"agent_graph_edges",
	"agent_graph_nodes",
	"agent_graph_run_steps",
	"agent_graph_runs",
	"agent_graphs",
	"document_description_embeddings",
	"document_descriptions",
	"document_embeddings",
	"document_ocr_results",
	"document_segmentations",
	"documents",
	"model_inference_calls",
	"models",
	"tools",
}

func main() {
	if err := env.LoadEnv(); err != nil {
		log.Fatal(fmt.Errorf("load env: %w", err))
	}

	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		log.Fatal("DATABASE_URL not set")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		log.Fatalf("failed to connect database: %v", err)
	}

	g := gen.NewGenerator(gen.Config{
		ModelPkgPath:      modelsDir,
		FieldNullable:     true,
		FieldCoverable:    false,
		FieldSignable:     false,
		FieldWithIndexTag: false,
		FieldWithTypeTag:  true,
	})

	g.UseDB(db)

	for _, table := range tables {
		// Postgres refuses an insert that names a generated column, and only
		// SQL queries read them, so the models leave them out.
		var generated []string
		if err := db.Raw(
			"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? AND is_generated = 'ALWAYS'",
			table,
		).Scan(&generated).Error; err != nil {
			log.Fatalf("failed to read the generated columns of %s: %v", table, err)
		}
		// Without ApplyBasic, gorm-gen writes the models and no query code.
		g.GenerateModel(table, gen.FieldIgnore(generated...))
	}

	// gorm-gen never removes a file, so the model of a dropped table would stay.
	if err := os.RemoveAll(modelsDir); err != nil {
		log.Fatalf("failed to remove the old models: %v", err)
	}
	g.Execute()

	log.Println("✅ Models generated successfully in " + modelsDir)
}
