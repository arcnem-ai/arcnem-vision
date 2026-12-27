package client

import (
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const (
	// Each service has one pool, and PostgreSQL allows 100 connections by default
	// for all of them together.
	maxOpenConnections = 20
	// A new connection costs several trips, so the ones of a busy moment stay for
	// the next. database/sql keeps only 2.
	maxIdleConnections = 10
	connectionIdleTime = 5 * time.Minute

	// Slower queries are logged, with placeholders instead of their values.
	slowQuery = time.Second
)

var (
	pgClientOnce sync.Once
	pgClient     *gorm.DB
	pgClientErr  error
)

func NewPGClient() (*gorm.DB, error) {
	pgClientOnce.Do(func() {
		databaseURL := os.Getenv("DATABASE_URL")
		if databaseURL == "" {
			pgClientErr = fmt.Errorf("DATABASE_URL not set")
			return
		}

		pgClient, pgClientErr = Open(databaseURL)
	})

	return pgClient, pgClientErr
}

// Open connects with the settings of the services. The Postgres tests use it too,
// so that they check what the services do.
func Open(databaseURL string) (*gorm.DB, error) {
	database, err := gorm.Open(postgres.New(postgres.Config{
		DSN:                  databaseURL,
		PreferSimpleProtocol: true,
	}), &gorm.Config{
		// A single statement is a transaction already. Work of several statements
		// that belong together opens its own with Transaction.
		SkipDefaultTransaction: true,
		Logger: logger.New(
			log.New(os.Stdout, "", 0),
			logger.Config{
				SlowThreshold:             slowQuery,
				LogLevel:                  logger.Warn,
				IgnoreRecordNotFoundError: true,
				ParameterizedQueries:      true,
				Colorful:                  true,
			},
		),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to connect database: %w", err)
	}
	pool, err := database.DB()
	if err != nil {
		return nil, fmt.Errorf("failed to read the database pool: %w", err)
	}
	pool.SetMaxOpenConns(maxOpenConnections)
	pool.SetMaxIdleConns(maxIdleConnections)
	pool.SetConnMaxIdleTime(connectionIdleTime)
	return database, nil
}
