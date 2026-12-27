package tools

import (
	"bytes"
	"strings"
)

func embeddableText(input string) string {
	text := string(bytes.ToValidUTF8([]byte(input), []byte{}))
	return strings.TrimSpace(text)
}
