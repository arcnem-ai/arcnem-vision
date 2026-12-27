package inference

import (
	"encoding/json"
	"math"
	"strings"
)

const (
	// FindingArea is a thing that the model found.
	FindingArea = "area"
	// FindingText is a text that the model read.
	FindingText = "text"
)

// Finding is an area or a text and its place in the picture. It has one shape for
// every model. The API reads the stored JSON with findingSchema in
// server/packages/shared/src/contracts/findings.ts.
type Finding struct {
	Kind string `json:"kind"`
	// Label names a thing, or the kind of a text block, such as title or table.
	Label string  `json:"label"`
	Text  *string `json:"text"`
	// Confidence is 0 to 1, or nil when the model gives none.
	Confidence *float64 `json:"confidence"`
	// Box is x_min, y_min, x_max, y_max as fractions of the upright picture, or nil
	// when the place is not known.
	Box *[4]float64 `json:"box"`
}

// newFinding is a text when the model read one, and an area otherwise. It removes
// NUL, which PostgreSQL refuses in jsonb.
func newFinding(label string, text string, confidence *float64, box *[4]float64) Finding {
	label, text = strings.ReplaceAll(label, "\x00", ""), strings.ReplaceAll(text, "\x00", "")
	finding := Finding{Kind: FindingArea, Label: label, Box: box}
	if text != "" {
		finding.Kind, finding.Text = FindingText, &text
	}
	if confidence != nil && *confidence >= 0 && *confidence <= 1 {
		finding.Confidence = confidence
	}
	return finding
}

// fractionBox divides the corners of a box by the size of the picture they belong
// to. It is nil when the size is not known or nothing of the box is in the picture.
func fractionBox(corners [4]float64, width, height float64) *[4]float64 {
	if !(width > 0 && height > 0) {
		return nil
	}
	var box [4]float64
	for side, length := range [4]float64{width, height, width, height} {
		value := corners[side] / length
		if math.IsNaN(value) {
			return nil
		}
		box[side] = min(max(value, 0), 1)
	}
	if box[0] >= box[2] || box[1] >= box[3] {
		return nil
	}
	return &box
}

func (r MaskResult) findings() []Finding {
	findings := make([]Finding, len(r.Masks))
	for i, mask := range r.Masks {
		var box *[4]float64
		if mask.Box != nil {
			box = fractionBox(*mask.Box, 1, 1)
		}
		findings[i] = newFinding(mask.Label, "", mask.Score, box)
	}
	return findings
}

// annotationFindings reads the list of annotations that semantic-segment-anything
// writes. It is nil for the answer of a model with another form, whose places are
// not known. The model scores its masks but not its labels, so there is no
// confidence.
func annotationFindings(result any) []Finding {
	if _, isList := result.([]any); !isList {
		return nil
	}
	var annotations []struct {
		ClassName string `json:"class_name"`
		// x, y, width and height in pixels.
		Box          []float64 `json:"bbox"`
		Segmentation struct {
			Size []float64 `json:"size"`
		} `json:"segmentation"`
	}
	encoded, err := json.Marshal(result)
	if err != nil || json.Unmarshal(encoded, &annotations) != nil {
		return nil
	}
	findings := make([]Finding, 0, len(annotations))
	for _, annotation := range annotations {
		box, size := annotation.Box, annotation.Segmentation.Size
		if annotation.ClassName == "" || len(box) != 4 || len(size) != 2 {
			return nil
		}
		corners := [4]float64{box[0], box[1], box[0] + box[2], box[1] + box[3]}
		findings = append(findings, newFinding(annotation.ClassName, "", nil, fractionBox(corners, size[1], size[0])))
	}
	return findings
}
