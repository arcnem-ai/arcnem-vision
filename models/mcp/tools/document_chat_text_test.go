package tools

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestExcerptsOfJapaneseTextKeepWholeCharacters(t *testing.T) {
	// 300 characters of 3 bytes each. The numbers of ASCII characters in front move
	// every cut to each place inside a character.
	for _, front := range []string{"", "a", "ab"} {
		text := front + strings.Repeat("港の倉庫に木箱", 21) + "請求書" + strings.Repeat("港の倉庫に木箱", 21) + "港の倉"
		for name, excerpt := range map[string]string{
			"start of the text": clipText(text, 220),
			"around a term":     excerptAroundTerms(text, []string{"請求書"}, 220),
		} {
			if !utf8.ValidString(excerpt) {
				t.Errorf("%s with %q in front: broken character in %q", name, front, excerpt)
			}
			if length := utf8.RuneCountInString(excerpt); length < 200 || length > 226 {
				t.Errorf("%s with %q in front: %d characters, want about 220", name, front, length)
			}
		}
		if excerpt := excerptAroundTerms(text, []string{"請求書"}, 220); !strings.Contains(excerpt, "請求書") {
			t.Errorf("the excerpt %q does not have the term", excerpt)
		}
	}
}

func TestExcerptOfTextThatGetsLongerInLowerCase(t *testing.T) {
	// The lower case of "Ⱥ" has one more byte than "Ⱥ".
	excerpt := excerptAroundTerms(strings.Repeat("Ⱥ", 300)+" crate", []string{"crate"}, 220)
	if !strings.HasSuffix(excerpt, " crate") || !utf8.ValidString(excerpt) {
		t.Fatalf("got %q, want the end of the text", excerpt)
	}
}

func TestExcerptsOfEnglishTextStayTheSame(t *testing.T) {
	text := strings.Repeat("x", 100) + " crate " + strings.Repeat("y", 300)
	want := "..." + strings.Repeat("x", 72) + " crate " + strings.Repeat("y", 141) + "..."
	if got := excerptAroundTerms(text, []string{"Crate"}, 220); got != want {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	if got, want := clipText(text, 110), strings.Repeat("x", 100)+" crate..."; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := clipText("short text", 10); got != "short text" {
		t.Errorf("a text that fits was cut: %q", got)
	}
}
