package clients

import (
	"bytes"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
)

// Jev and the Gemini decision models ask and answer in the same shape. Only the
// envelope around it differs.

const decisionWireNoul = "noul"

type decisionQuestion struct {
	Type         string `json:"type"`
	Instructions string `json:"instructions"`
	// Criteria is an orderedObject for a choice and a list for a score.
	Criteria any `json:"criteria,omitempty"`
}

type decisionAnswer struct {
	Type          string             `json:"type"`
	Noul          *float64           `json:"noul"`
	Choice        string             `json:"choice"`
	Score         *float64           `json:"score"`
	Confidence    *float64           `json:"confidence"`
	Probabilities map[string]float64 `json:"probabilities"`
	// Reason is in neither API's documentation on 2026-12-24. An answer that has one
	// keeps it.
	Reason any `json:"reason"`
}

// orderedObject keeps the order of its fields. Jev leans toward the first
// option, so the order a person chose must reach the model; a Go map would
// sort the options by name.
type orderedObject []orderedField

type orderedField struct {
	Key   string
	Value any
}

func (o orderedObject) MarshalJSON() ([]byte, error) {
	var out bytes.Buffer
	out.WriteByte('{')
	for index, field := range o {
		if index > 0 {
			out.WriteByte(',')
		}
		key, err := json.Marshal(field.Key)
		if err != nil {
			return nil, err
		}
		value, err := json.Marshal(field.Value)
		if err != nil {
			return nil, err
		}
		out.Write(key)
		out.WriteByte(':')
		out.Write(value)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

// newDecisionQuestion maps a question. noDescription is what the provider wants
// for a choice without a description. It is false for an unknown type.
func newDecisionQuestion(question DecisionQuestion, noDescription any) (decisionQuestion, bool) {
	wire := decisionQuestion{Type: question.Type, Instructions: question.Instructions}
	switch question.Type {
	case DecisionQuestionPredicate:
		wire.Type = decisionWireNoul
	case DecisionQuestionChoice:
		criteria := orderedObject{}
		for _, choice := range question.Choices {
			field := orderedField{Key: choice.Value, Value: noDescription}
			if choice.Description != "" {
				field.Value = choice.Description
			}
			criteria = append(criteria, field)
		}
		wire.Criteria = criteria
	case DecisionQuestionScore:
		criteria := make([]string, 0, len(question.Levels))
		for _, level := range question.Levels {
			text := level.Value
			if level.Description != "" {
				text += ": " + level.Description
			}
			criteria = append(criteria, text)
		}
		wire.Criteria = criteria
	default:
		return decisionQuestion{}, false
	}
	return wire, true
}

func mapDecisionAnswers(questions []DecisionQuestion, answers map[string]decisionAnswer) ([]DecisionAnswer, error) {
	byName := make(map[string]DecisionQuestion, len(questions))
	for _, question := range questions {
		byName[question.Name] = question
	}
	result := make([]DecisionAnswer, 0, len(answers))
	// ValidateDecisionResult reports a missing question, an unknown one and an
	// answer of the wrong type.
	for _, name := range slices.Sorted(maps.Keys(answers)) {
		answer, question := answers[name], byName[name]
		mapped := DecisionAnswer{Name: name, Type: answer.Type, Confidence: answer.Confidence, Reason: shortReason(answer.Reason)}
		var options []DecisionOption
		key := func(index int) string { return strconv.Itoa(index) }
		switch answer.Type {
		case decisionWireNoul:
			mapped.Type = DecisionQuestionPredicate
			mapped.Probability = answer.Noul
		case DecisionQuestionChoice:
			mapped.Choice = answer.Choice
			options = question.Choices
			key = func(index int) string { return options[index].Value }
		case DecisionQuestionScore:
			mapped.Score = answer.Score
			options = question.Levels
		default:
			return nil, &DecisionResponseError{Reason: "unknown answer type"}
		}
		if question.Type == mapped.Type {
			for index, option := range options {
				if probability, ok := answer.Probabilities[key(index)]; ok {
					mapped.Probabilities = append(mapped.Probabilities, DecisionProbability{Value: option.Value, Probability: probability})
				}
			}
			if len(mapped.Probabilities) != len(answer.Probabilities) {
				return nil, &DecisionResponseError{Reason: "a probability does not belong to any option of its question"}
			}
		}
		result = append(result, mapped)
	}
	return result, nil
}
