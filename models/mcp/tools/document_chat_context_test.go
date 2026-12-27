package tools

import (
	"reflect"
	"testing"
)

func TestBuildDocumentContextScopeStaysInsideTheSelection(t *testing.T) {
	for name, test := range map[string]struct {
		selected  []string
		requested []string
		want      []string
	}{
		"a document outside the selection": {[]string{"a"}, []string{"b"}, nil},
		"one inside and one outside":       {[]string{"a", "c"}, []string{"b", "a"}, []string{"a"}},
		"no selection":                     {nil, []string{"b"}, []string{"b"}},
		"no requested document":            {[]string{"a"}, nil, nil},
	} {
		t.Run(name, func(t *testing.T) {
			scope, ok := buildDocumentContextScope(ReadDocumentContextInput{
				DocumentIDs: test.requested,
				Scope:       ChatDocumentScope{OrganizationID: "org-1", DocumentIDs: test.selected},
			})
			if ok != (test.want != nil) {
				t.Fatalf("readable = %t with documents %v, want documents %v", ok, scope.DocumentIDs, test.want)
			}
			if ok && !reflect.DeepEqual(scope.DocumentIDs, test.want) {
				t.Fatalf("documents = %v, want %v", scope.DocumentIDs, test.want)
			}
		})
	}
}
