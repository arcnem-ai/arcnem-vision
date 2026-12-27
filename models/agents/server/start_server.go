package server

import (
	"context"
	"fmt"
	"net/http"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/agents/jobs"
	"github.com/arcnem-ai/arcnem-vision/models/db/client"
	"github.com/arcnem-ai/arcnem-vision/models/shared/env"
	"github.com/gin-gonic/gin"
)

func StartServer() error {
	if err := env.LoadEnv(); err != nil {
		return fmt.Errorf("load env: %w", err)
	}
	orgConcurrencyLimit, err := jobs.ReadOrgConcurrencyLimit()
	if err != nil {
		return err
	}

	// A DSN with a mistake must not wait for the first failure to show.
	sentry, err := clients.NewSentryClient()
	if err != nil {
		return err
	}
	sentry.Close()

	router := newRouter()

	ctx := context.Background()

	inngestClient, err := clients.NewInngestClient()
	if err != nil {
		return err
	}
	dbClient, err := client.NewPGClient()
	if err != nil {
		return err
	}
	s3Client, err := clients.NewS3Client(ctx)
	if err != nil {
		return err
	}
	mcpClient, err := clients.NewMCPClient()
	if err != nil {
		return err
	}

	if err := jobs.RegisterJobs(inngestClient, dbClient, s3Client, mcpClient, orgConcurrencyLimit); err != nil {
		return err
	}

	inngestHandler, err := clients.NewInngestHandler(inngestClient)
	if err != nil {
		return err
	}
	publicInngestHandler := gin.WrapH(clients.RequireSignedInngestSync(inngestHandler))
	router.POST(clients.InngestServePath, publicInngestHandler)
	router.GET(clients.InngestServePath, publicInngestHandler)
	router.PUT(clients.InngestServePath, publicInngestHandler)
	go clients.SyncInngestFunctions(ctx, inngestHandler)

	return router.Run()
}

// newRouter answers the health probe and logs every request that is not routine.
// The probe and Inngest call all day, so their successful calls are left out.
func newRouter() *gin.Engine {
	router := gin.New()
	router.Use(gin.LoggerWithConfig(gin.LoggerConfig{Skip: func(c *gin.Context) bool {
		path := c.Request.URL.Path
		return c.Writer.Status() < http.StatusBadRequest && (path == "/health" || path == clients.InngestServePath)
	}}), gin.Recovery())
	router.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"status": "ok",
		})
	})
	return router
}
