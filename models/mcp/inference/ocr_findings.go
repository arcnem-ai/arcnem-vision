package inference

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"unicode"
)

// deepseekScale is the largest coordinate of DeepSeek-OCR, whatever the size of the
// image: https://huggingface.co/deepseek-ai/DeepSeek-OCR, modeling_deepseekocr.py.
const deepseekScale = 999

var (
	// DeepSeek-OCR writes this before each block. The text of the block follows.
	deepseekBlock = regexp.MustCompile(`(?s)<\|ref\|>(.*?)<\|/ref\|><\|det\|>(.*?)<\|/det\|>`)

	headingMark = regexp.MustCompile(`(?m)^#{1,6}\s+`)
	tableTag    = regexp.MustCompile(`(?i)</?(?:table|thead|tbody|tr|td|th|br)\b[^>]*>`)
	spaces      = regexp.MustCompile(`\s+`)
)

// deepseekFindings reads the blocks out of the model's answer. It is nil when the
// answer has none, as with the task Free OCR.
func deepseekFindings(output any) []Finding {
	answer, _ := output.(string)
	blocks := deepseekBlock.FindAllStringSubmatchIndex(answer, -1)
	var findings []Finding
	for i, block := range blocks {
		end := len(answer)
		if i+1 < len(blocks) {
			end = blocks[i+1][0]
		}
		label := strings.TrimSpace(answer[block[2]:block[3]])
		text := plainText(answer[block[1]:end])
		var corners [][4]float64
		if json.Unmarshal([]byte(answer[block[4]:block[5]]), &corners) != nil || len(corners) == 0 {
			findings = append(findings, newFinding(label, text, nil, nil))
			continue
		}
		if text != "" {
			// One text can go over several boxes, for example two columns.
			corners = [][4]float64{boxAround(corners)}
		}
		for _, box := range corners {
			findings = append(findings, newFinding(label, text, nil, fractionBox(box, deepseekScale, deepseekScale)))
		}
	}
	return findings
}

func boxAround(boxes [][4]float64) [4]float64 {
	around := boxes[0]
	for _, box := range boxes[1:] {
		around = [4]float64{
			min(around[0], box[0]), min(around[1], box[1]),
			max(around[2], box[2]), max(around[3], box[3]),
		}
	}
	return around
}

// dotsFindings reads the layout blocks that dots.ocr writes as JSON into its text,
// with boxes in pixels of the image it got. It is nil when the text is no layout, as
// with the prompt mode ocr_only.
func dotsFindings(output any, image Image) []Finding {
	object, _ := output.(map[string]any)
	layout, _ := object["text"].(string)
	var blocks []json.RawMessage
	if json.Unmarshal([]byte(layout), &blocks) != nil || blocks == nil {
		return nil
	}
	confidence := dotsConfidence(object["word_confidences"], layout)
	findings := make([]Finding, 0, len(blocks))
	searched := 0
	for _, encoded := range blocks {
		var block struct {
			Box      []float64       `json:"bbox"`
			Category string          `json:"category"`
			Text     json.RawMessage `json:"text"`
		}
		if json.Unmarshal(encoded, &block) != nil || len(block.Box) != 4 {
			return nil
		}
		start := searched + strings.Index(layout[searched:], string(encoded))
		searched = start + len(encoded)

		var text string
		var score *float64
		if json.Unmarshal(block.Text, &text) == nil && text != "" {
			textStart := start + strings.LastIndex(string(encoded), string(block.Text))
			score = confidence(textStart, textStart+len(block.Text))
		}
		findings = append(findings, newFinding(
			block.Category, plainText(text), score,
			fractionBox([4]float64(block.Box), float64(image.Width), float64(image.Height)),
		))
	}
	return findings
}

// dotsConfidence returns the average confidence of the words in a part of the
// layout. The model rates the words of its JSON, not of the picture, so the ones of
// the coordinates must stay out. It gives nil when the words are not those of the
// layout.
func dotsConfidence(words any, layout string) func(start, end int) *float64 {
	// The words have other spaces than the layout, so both are compared without.
	position := make([]int, len(layout)+1)
	var compact strings.Builder
	for i, char := range layout {
		for offset := range len(string(char)) {
			position[i+offset] = compact.Len()
		}
		if withoutSpace(char) >= 0 {
			compact.WriteRune(char)
		}
	}
	position[len(layout)] = compact.Len()

	type rated struct {
		start, end int
		confidence float64
	}
	var ratings []rated
	at := 0
	entries, _ := words.([]any)
	for _, entry := range entries {
		word, _ := entry.(map[string]any)
		written, _ := word["word"].(string)
		value, hasValue := word["confidence"].(float64)
		written = strings.Map(withoutSpace, written)
		if !hasValue || !strings.HasPrefix(compact.String()[at:], written) {
			ratings = nil
			break
		}
		ratings = append(ratings, rated{at, at + len(written), value})
		at += len(written)
	}

	return func(start, end int) *float64 {
		start, end = position[start], position[end]
		sum, count := 0.0, 0
		for _, word := range ratings {
			if word.start < end && word.end > start {
				sum += word.confidence
				count++
			}
		}
		if count == 0 {
			return nil
		}
		average := math.Round(sum/float64(count)*1e4) / 1e4
		return &average
	}
}

// withoutSpace tells strings.Map to drop every space, also the full-width one of
// Japanese text.
func withoutSpace(char rune) rune {
	if unicode.IsSpace(char) {
		return -1
	}
	return char
}

// plainText is a block as a person reads it, in one line and without the marks of
// Markdown headings, bold text and HTML tables.
func plainText(markdown string) string {
	text := headingMark.ReplaceAllString(strings.TrimSpace(markdown), "")
	text = strings.ReplaceAll(tableTag.ReplaceAllString(text, " "), "**", "")
	return strings.TrimSpace(spaces.ReplaceAllString(text, " "))
}
