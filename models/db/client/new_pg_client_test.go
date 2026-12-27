package client

import (
	"context"
	"database/sql"
	"os"
	"testing"
)

func TestNewPGClientRequiresDatabaseURL(t *testing.T) {
	t.Setenv("DATABASE_URL", "")

	db, err := NewPGClient()
	if err == nil {
		t.Fatal("expected missing DATABASE_URL to return an error")
	}
	if db != nil {
		t.Fatal("expected db client to be nil when DATABASE_URL is missing")
	}
}

func TestOpenLimitsAndKeepsItsConnections(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	db, err := Open(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if limit := pool.Stats().MaxOpenConnections; limit != maxOpenConnections {
		t.Errorf("the pool opens up to %d connections, want %d", limit, maxOpenConnections)
	}

	// A busy moment, after which the connections stay for the next one.
	busy := make([]*sql.Conn, 5)
	for i := range busy {
		if busy[i], err = pool.Conn(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	for _, connection := range busy {
		if err := connection.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if idle := pool.Stats().Idle; idle != len(busy) {
		t.Errorf("%d of %d connections stayed open", idle, len(busy))
	}
}
