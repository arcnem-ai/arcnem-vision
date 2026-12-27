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
		OutPath:           "./gen/queries",
		ModelPkgPath:      "./gen/models",
		FieldNullable:     true,
		FieldCoverable:    false,
		FieldSignable:     false,
		FieldWithIndexTag: false,
		FieldWithTypeTag:  true,
	})

	g.UseDB(db)

	var tables []string
	db.Raw("SELECT tablename FROM pg_tables WHERE schemaname = 'public'").Scan(&tables)

	for _, table := range tables {
		if table != "__drizzle_migrations" {
			// Postgres refuses an insert that names a generated column, and only
			// SQL queries read them, so the models leave them out.
			var generated []string
			if err := db.Raw(
				"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? AND is_generated = 'ALWAYS'",
				table,
			).Scan(&generated).Error; err != nil {
				log.Fatalf("failed to read the generated columns of %s: %v", table, err)
			}
			g.ApplyBasic(g.GenerateModel(table, gen.FieldIgnore(generated...)))
		}
	}

	g.Execute()

	log.Println("✅ Models generated successfully in ./db/models and ./db/query")
}
