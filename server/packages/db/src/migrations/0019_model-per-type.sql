DROP INDEX "models_provider_name_version_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "models_provider_name_version_type_unique" ON "models" USING btree ("provider","name","version","type");