package tools

import (
	"sort"
	"strings"
)

func expandedDocumentSearchLimit(limit int) int {
	candidateLimit := limit * 3
	if candidateLimit < hybridSearchCandidateFloor {
		candidateLimit = hybridSearchCandidateFloor
	}
	if candidateLimit > maxHybridSearchCandidateLimit {
		candidateLimit = maxHybridSearchCandidateLimit
	}
	return candidateLimit
}

func fuseDocumentSearchSignalSets(
	signalSets []documentSearchSignalSet,
	limit int,
) []documentSearchCandidate {
	type fusedDocumentScore struct {
		Row                   documentSearchRow
		Score                 float64
		DefaultMatchReason    string
		StrongestContribution float64
	}

	byDocumentID := map[string]*fusedDocumentScore{}
	for _, signalSet := range signalSets {
		for index, row := range signalSet.Rows {
			if strings.TrimSpace(row.DocumentID) == "" {
				continue
			}

			contribution := signalSet.Weight /
				(reciprocalRankFusionOffset + float64(index+1))
			accumulator, ok := byDocumentID[row.DocumentID]
			if !ok {
				row.Score = 0
				accumulator = &fusedDocumentScore{Row: row}
				byDocumentID[row.DocumentID] = accumulator
			}

			accumulator.Score += contribution
			if contribution > accumulator.StrongestContribution {
				accumulator.StrongestContribution = contribution
				accumulator.DefaultMatchReason = signalSet.DefaultMatchReason
			}
		}
	}

	candidates := make([]documentSearchCandidate, 0, len(byDocumentID))
	for _, candidate := range byDocumentID {
		candidate.Row.Score = candidate.Score
		candidates = append(candidates, documentSearchCandidate{
			Row:                candidate.Row,
			DefaultMatchReason: candidate.DefaultMatchReason,
		})
	}

	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].Row.Score == candidates[j].Row.Score {
			return candidates[i].Row.CreatedAt.After(candidates[j].Row.CreatedAt)
		}
		return candidates[i].Row.Score > candidates[j].Row.Score
	})

	if len(candidates) > limit {
		candidates = candidates[:limit]
	}

	return candidates
}
