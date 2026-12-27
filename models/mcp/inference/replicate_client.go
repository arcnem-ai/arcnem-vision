package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
)

const replicateAPIURL = "https://api.replicate.com/v1"

// replicateClient is the one way to Replicate.
type replicateClient struct{ *hostClient }

// newReplicateClient reads the token when a call needs it, so the service
// starts without one.
func newReplicateClient() (*replicateClient, error) {
	token := strings.TrimSpace(os.Getenv("REPLICATE_API_TOKEN"))
	if token == "" {
		return nil, errors.New("REPLICATE_API_TOKEN is not set on the MCP service; image and description embeddings, OCR and the segmentation models of Replicate need it, and a chat provider's key cannot replace it")
	}
	return &replicateClient{&hostClient{
		name:      "replicate",
		provider:  providers.Replicate,
		header:    map[string]string{"Authorization": "Bearer " + token},
		detail:    replicateDetail,
		askedWait: replicateAskedWait,
		http:      &http.Client{Transport: http.DefaultTransport},
	}}, nil
}

// replicateDetail is what an error answer says, without links. A body that is not
// Replicate's own error is not quoted.
func replicateDetail(status int, body []byte) string {
	if status == http.StatusUnauthorized {
		return "the provider refused the key in REPLICATE_API_TOKEN"
	}
	var answer struct {
		Title  string `json:"title"`
		Detail string `json:"detail"`
	}
	if json.Unmarshal(body, &answer) != nil || answer.Title+answer.Detail == "" {
		return "no details"
	}
	if answer.Detail == "" {
		return providerText(answer.Title)
	}
	return providerText(answer.Detail)
}

// Replicate names the wait in the text of a 429 and not in a header: "Your rate
// limit resets in ~30s" or "Expected available in 1 second".
var replicateWaitPattern = regexp.MustCompile(`(?i)throttled.*\bin ~?(\d{1,6}) ?s`)

func replicateAskedWait(body []byte) time.Duration {
	match := replicateWaitPattern.FindSubmatch(body)
	if match == nil {
		return 0
	}
	seconds, _ := strconv.Atoi(string(match[1]))
	return time.Duration(seconds) * time.Second
}

// uploadImage stores the image at Replicate and returns its link there and a
// function that deletes it.
func (c *replicateClient) uploadImage(ctx context.Context, info *CallInfo, image Image) (string, func(), error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {fmt.Sprintf(`form-data; name="content"; filename="%s.jpg"`, image.Name)},
		"Content-Type":        {image.MIMEType},
	})
	if err == nil {
		_, err = part.Write(image.Data)
	}
	if err == nil {
		err = form.Close()
	}
	if err != nil {
		return "", nil, fmt.Errorf("failed to encode the image for replicate: %w", err)
	}

	file, err := c.send(ctx, info, hostRequest{
		method: http.MethodPost,
		url:    replicateAPIURL + "/files",
		body:   body.Bytes(),
		header: map[string]string{"Content-Type": form.FormDataContentType()},
	})
	if err != nil {
		return "", nil, fmt.Errorf("failed to upload the image: %w", err)
	}
	remove := func() {
		fileID := asString(file["id"])
		if fileID == "" {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), hostCleanupTimeout)
		defer cancel()
		// The call is over, so repeats of this request do not count for it.
		if _, err := c.send(cleanupCtx, &CallInfo{}, hostRequest{
			method: http.MethodDelete,
			url:    replicateAPIURL + "/files/" + url.PathEscape(fileID),
		}); err != nil {
			log.Printf("replicate image cleanup failed name=%s err=%v", image.Name, err)
		}
	}
	urls, _ := file["urls"].(map[string]any)
	fileURL := asString(urls["get"])
	if fileURL == "" {
		remove()
		return "", nil, InvalidAnswer(errors.New("replicate returned no link for the uploaded image"))
	}
	return fileURL, remove, nil
}
