package inference

import (
	"errors"
	"fmt"
)

// textPrompt takes the prompt out of the input_params of a workflow, which are the
// same for every model with a MaskResult. The adapter turns it into the model's own
// field, which a workflow cannot set. Without a prompt nothing may be sent: a host
// could bill a run for its own example.
func textPrompt(params map[string]any, ownField string) (string, error) {
	prompt := asString(params["text_prompt"])
	if prompt == "" {
		return "", &callError{codeInvalidInput, errors.New("the segmentation model needs a text_prompt in input_params: a short name of what to find")}
	}
	if _, ok := params[ownField]; ok {
		return "", &callError{codeInvalidInput, fmt.Errorf("the segmentation model takes a text_prompt in input_params, not %s", ownField)}
	}
	return prompt, nil
}

// MaskResult is the result of every segmentation model that finds objects by a
// text prompt, so a workflow can change the model and still read it. An image
// without the object has no masks, which is not an error.
type MaskResult struct {
	Masks []Mask `json:"masks"`
}

// Mask is one object that the model found.
type Mask struct {
	// Label is the text prompt that found it.
	Label string `json:"label"`
	// Score is 0 to 1, or nil when the model gives none.
	Score *float64 `json:"score"`
	// Box is x_min, y_min, x_max, y_max as fractions of the image, because the
	// model can get a smaller copy of it. It is nil when the model gives none.
	Box *[4]float64 `json:"box"`
	// RLE has the pixels of the object, or is nil when the model gives none.
	RLE *MaskRLE `json:"rle,omitempty"`
}

// MaskRLE is a mask in the compressed run-length encoding of COCO, which
// pycocotools and most annotation tools read.
type MaskRLE struct {
	// Size is the height and the width of the image that the model got.
	Size   [2]int `json:"size"`
	Counts string `json:"counts"`
}

// encodeMask encodes the pixels of a mask, which are 0 or 1 and row by row.
func encodeMask(pixels []byte, height, width int) *MaskRLE {
	// The runs go down the columns, and the first one counts zeros.
	var runs []int
	run, current := 0, byte(0)
	for x := range width {
		for y := range height {
			if pixel := pixels[y*width+x]; pixel != current {
				runs = append(runs, run)
				run, current = 0, pixel
			}
			run++
		}
	}
	runs = append(runs, run)

	// From the fourth on, a run is its difference to the one two before it. Each
	// is written in groups of 5 bits, lowest first, and bit 6 says that more follow.
	var counts []byte
	for i, value := range runs {
		if i > 2 {
			value -= runs[i-2]
		}
		for more := true; more; {
			group := value & 0x1f
			value >>= 5
			if group&0x10 != 0 {
				more = value != -1
			} else {
				more = value != 0
			}
			if more {
				group |= 0x20
			}
			counts = append(counts, byte(group+48))
		}
	}
	return &MaskRLE{Size: [2]int{height, width}, Counts: string(counts)}
}
