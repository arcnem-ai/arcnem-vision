package tools

import (
	"strings"
	"time"
)

func buildDocumentSearchMatches(rows []documentSearchRow, query string, defaultMatchReason string) []DocumentSearchMatch {
	matches := make([]DocumentSearchMatch, 0, len(rows))
	for _, row := range rows {
		matches = append(
			matches,
			buildDocumentSearchMatch(row, query, defaultMatchReason, true),
		)
	}

	return matches
}

func buildDocumentSearchMatchesFromCandidates(candidates []documentSearchCandidate, query string) []DocumentSearchMatch {
	matches := make([]DocumentSearchMatch, 0, len(candidates))
	for _, candidate := range candidates {
		matches = append(
			matches,
			buildDocumentSearchMatch(
				candidate.Row,
				query,
				candidate.DefaultMatchReason,
				false,
			),
		)
	}

	return matches
}

func buildDocumentSearchMatch(
	row documentSearchRow,
	query string,
	defaultMatchReason string,
	allowDefaultForEmptyQuery bool,
) DocumentSearchMatch {
	name := documentFileName(row.FileName, row.ObjectKey)
	label := buildDocumentLabel(name, row.DocumentID)
	snippet, matchReason := buildSearchSnippet(
		query,
		row.DescriptionText,
		row.OCRText,
		name,
		row.ProjectName,
		row.APIKeyName,
	)
	if snippet == "" {
		snippet = buildPreferredExcerpt(row.DescriptionText, row.OCRText, name)
	}
	if defaultMatchReason != "" && (matchReason == "document context" || (allowDefaultForEmptyQuery && strings.TrimSpace(query) == "")) {
		matchReason = defaultMatchReason
	}

	citation := DocumentChatCitation{
		DocumentID:  row.DocumentID,
		ProjectID:   row.ProjectID,
		ProjectName: row.ProjectName,
		APIKeyID:    row.APIKeyID,
		APIKeyName:  row.APIKeyName,
		Label:       label,
		Excerpt:     snippet,
		MatchReason: matchReason,
	}

	return DocumentSearchMatch{
		DocumentID:  row.DocumentID,
		ObjectKey:   row.ObjectKey,
		FileName:    row.FileName,
		ContentType: row.ContentType,
		SizeBytes:   row.SizeBytes,
		CreatedAt:   row.CreatedAt.Format(time.RFC3339),
		ProjectID:   row.ProjectID,
		ProjectName: row.ProjectName,
		APIKeyID:    row.APIKeyID,
		APIKeyName:  row.APIKeyName,
		Label:       label,
		Snippet:     snippet,
		MatchReason: matchReason,
		Score:       row.Score,
		Citation:    citation,
	}
}
