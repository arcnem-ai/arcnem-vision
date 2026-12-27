package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

const (
	replicateAPIURL             = "https://api.replicate.com/v1"
	replicateFileCleanupTimeout = 10 * time.Second
	replicateDetailLimit        = 300
)

// replicateRetry is how requests to Replicate are repeated.
var replicateRetry = retry.Default

// replicateClient is the one way to Replicate, so all requests have the same
// token, repeats and errors.
type replicateClient struct {
	token string
	http  *http.Client
}

// newReplicateClient reads the token when a call needs it, so the service
// starts without one.
func newReplicateClient() (*replicateClient, error) {
	token := strings.TrimSpace(os.Getenv("REPLICATE_API_TOKEN"))
	if token == "" {
		return nil, errors.New("REPLICATE_API_TOKEN is not set on the MCP service; image and description embeddings, OCR and segmentation run on Replicate, and a chat provider's key cannot replace it")
	}
	return &replicateClient{token: token, http: &http.Client{Transport: http.DefaultTransport}}, nil
}

type replicateRequest struct {
	method string
	url    string
	body   []byte
	header map[string]string
}

// replicateStatusError is an error answer of Replicate.
type replicateStatusError struct {
	status int
	asked  time.Duration
	detail string
}

func (e *replicateStatusError) Error() string {
	return fmt.Sprintf("replicate request failed status=%d: %s", e.status, e.detail)
}

// send makes one request and repeats it while that is safe. info counts the
// repeats. The answer is nil when it has no body.
func (c *replicateClient) send(ctx context.Context, info *CallInfo, request replicateRequest) (map[string]any, error) {
	for attempt := 1; ; attempt++ {
		answer, err := c.sendOnce(ctx, request)
		if err == nil {
			return answer, nil
		}
		var failure *replicateStatusError
		var asked time.Duration
		if errors.As(err, &failure) {
			asked = failure.asked
		}
		if !replicateRepeatable(request.method, err) || !replicateRetry.Wait(ctx, attempt, asked) {
			return nil, err
		}
		info.Attempts++
		log.Printf("replicate request repeated method=%s attempt=%d code=%s", request.method, attempt+1, ErrorCode(err))
	}
}

// replicateRepeatable says whether a failed request may be sent again. A POST
// starts a paid job or stores an image, so it is only repeated when Replicate
// surely did not take it. After a lost connection or an answer of a gateway (502
// and 504) that is not known: the job can be running.
func replicateRepeatable(method string, err error) bool {
	var failure *replicateStatusError
	answered := errors.As(err, &failure)
	if method != http.MethodPost {
		if answered {
			return retry.TransientStatus(failure.status)
		}
		return retry.ConnectionFailed(err)
	}
	if answered {
		switch failure.status {
		case http.StatusTooManyRequests, http.StatusInternalServerError, http.StatusServiceUnavailable:
			return true
		}
		return false
	}
	var connection *net.OpError
	return errors.As(err, &connection) && connection.Op == "dial"
}

func (c *replicateClient) sendOnce(ctx context.Context, request replicateRequest) (map[string]any, error) {
	httpRequest, err := http.NewRequestWithContext(ctx, request.method, request.url, bytes.NewReader(request.body))
	if err != nil {
		return nil, fmt.Errorf("failed to build replicate request: %w", s3.DownloadError(request.url, err))
	}
	httpRequest.Header.Set("Authorization", "Bearer "+c.token)
	httpRequest.Header.Set("Content-Type", "application/json")
	for name, value := range request.header {
		httpRequest.Header.Set(name, value)
	}

	response, err := c.http.Do(httpRequest)
	if err != nil {
		return nil, &callError{codeConnectionFailed, fmt.Errorf("replicate request failed %w", s3.DownloadError(request.url, err))}
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		failure := &replicateStatusError{
			status: response.StatusCode,
			asked:  max(retry.After(response.Header), replicateAskedWait(body)),
			detail: replicateDetail(response.StatusCode, body),
		}
		return nil, &callError{strconv.Itoa(response.StatusCode), failure}
	}
	if err != nil {
		return nil, &callError{codeConnectionFailed, fmt.Errorf("failed to read replicate's answer %w", s3.DownloadError(request.url, err))}
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return nil, nil
	}
	var answer map[string]any
	if err := json.Unmarshal(body, &answer); err != nil {
		// The error of encoding/json can quote the body, which can be a page.
		return nil, InvalidAnswer(fmt.Errorf("replicate answered status=%d with something that is not a JSON object", response.StatusCode))
	}
	return answer, nil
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

// providerText is a host's own text for an error: one short line without links.
func providerText(text string) string {
	runes := []rune(strings.Join(strings.Fields(s3.RemoveAllLinks(text)), " "))
	if len(runes) > replicateDetailLimit {
		return string(runes[:replicateDetailLimit]) + "..."
	}
	return string(runes)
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

	file, err := c.send(ctx, info, replicateRequest{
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
		cleanupCtx, cancel := context.WithTimeout(context.Background(), replicateFileCleanupTimeout)
		defer cancel()
		// The call is over, so repeats of this request do not count for it.
		if _, err := c.send(cleanupCtx, &CallInfo{}, replicateRequest{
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

func asString(value any) string {
	text, _ := value.(string)
	return strings.TrimSpace(text)
}
