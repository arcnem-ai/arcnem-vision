package main

import (
	"log"
	"os"

	"github.com/arcnem-ai/arcnem-vision/models/mcp/server"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

func main() {
	log.SetOutput(s3.LogWriter(os.Stderr))
	if err := server.StartServer(); err != nil {
		log.Fatal(err)
	}
}
