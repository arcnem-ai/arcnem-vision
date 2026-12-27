package tools

import (
	"context"
	"fmt"

	"gorm.io/gorm"
)

// The HNSW indexes are on embedding::vector(N) for rows with embedding_dim = N.
// A query uses one only with the same cast and a constant dimension, and only
// when the scope filter is a scalar subquery: with plain joins the planner
// expects one row and sorts the whole scope instead.
//
// The index covers every organization, so it is slow for a small scope: it walks
// past everyone else's vectors, and it can miss the best matches when the
// question is unrelated to the scope. Small scopes are compared one by one, which
// is fast and exact. hnsw.max_scan_tuples limits the walk for the others.
// enable_sort is off so that stale table statistics cannot hide the index.
// The API's document-api.ts follows the same rules.
const (
	exactSearchMaxDocuments = 5000
	vectorSearchSettings    = `SELECT
		set_config('enable_sort', 'off', true),
		set_config('hnsw.iterative_scan', 'strict_order', true),
		set_config('hnsw.ef_search', '400', true),
		set_config('hnsw.max_scan_tuples', '4000', true)`
)

// largeSearchScope is an expression that says whether a search goes through the
// index instead of through every document in scope. scopeFilters are conditions on
// documents d.
func largeSearchScope(scopeFilters string) string {
	return fmt.Sprintf(
		"(SELECT count(*) > %d FROM (SELECT 1 FROM documents d WHERE %s LIMIT %d) scoped)",
		exactSearchMaxDocuments,
		scopeFilters,
		exactSearchMaxDocuments+1,
	)
}

// runVectorSearch runs query with the vector index, or exactly when the scope is
// small or the index gave fewer rows than the limit.
func runVectorSearch[T any](
	ctx context.Context,
	db *gorm.DB,
	scopeFilters string,
	scopeArgs []any,
	limit int,
	query func(tx *gorm.DB, useIndex bool) ([]T, error),
) ([]T, error) {
	var useIndex bool
	if err := db.WithContext(ctx).Raw("SELECT "+largeSearchScope(scopeFilters), scopeArgs...).Scan(&useIndex).Error; err != nil {
		return nil, fmt.Errorf("search scope query failed: %w", err)
	}
	return runVectorQuery(ctx, db, useIndex, limit, query)
}

// runVectorQuery is runVectorSearch for a scope whose size is known.
func runVectorQuery[T any](
	ctx context.Context,
	db *gorm.DB,
	useIndex bool,
	limit int,
	query func(tx *gorm.DB, useIndex bool) ([]T, error),
) ([]T, error) {
	db = db.WithContext(ctx)

	if useIndex {
		var rows []T
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Exec(vectorSearchSettings).Error; err != nil {
				return fmt.Errorf("vector search settings failed: %w", err)
			}
			var err error
			rows, err = query(tx, true)
			return err
		})
		if err != nil {
			return nil, err
		}
		if len(rows) >= limit {
			return rows, nil
		}
	}

	return query(db, false)
}
