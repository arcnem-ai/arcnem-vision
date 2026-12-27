package providers

import "testing"

func TestExplain(t *testing.T) {
	for name, tc := range map[string]struct {
		provider string
		answer   Answer
		want     string
	}{
		"refused key":                   {OpenAI, Answer{Status: 401, Code: "invalid_api_key"}, KeyRefused},
		"key without the right":         {Anthropic, Answer{Status: 403, Code: "permission_error"}, KeyRefused},
		"OpenAI's unsupported region":   {OpenAI, Answer{Status: 403, Code: "unsupported_country_region_territory"}, ""},
		"unsupported region in a body":  {OpenAI, Answer{Status: 403, Text: `{"error":{"code":"unsupported_country_region_territory"}}`}, ""},
		"OpenRouter refuses the key":    {OpenRouter, Answer{Status: 401, Code: "authentication"}, KeyRefused},
		"OpenRouter's other refusals":   {OpenRouter, Answer{Status: 403, Code: "permission_denied"}, ""},
		"no credit":                     {OpenRouter, Answer{Status: 402}, NoCredit},
		"OpenAI quota":                  {OpenAI, Answer{Status: 429, Code: "insufficient_quota"}, NoCredit},
		"OpenAI quota in a body":        {OpenAI, Answer{Status: 429, Text: `{"error":{"type":"insufficient_quota"}}`}, NoCredit},
		"Google's daily quota":          {Google, Answer{Status: 429, Code: "quota_exceeded"}, NoCredit},
		"Claude account without credit": {Anthropic, Answer{Status: 400, Text: "Your credit balance is too low to access the Anthropic API."}, NoCredit},
		"Claude usage limit":            {Anthropic, Answer{Status: 400, Code: "invalid_request_error", Text: "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}, NoCredit},
		"Claude workspace limit":        {Anthropic, Answer{Status: 400, Text: "You have reached your specified workspace API usage limits."}, NoCredit},
		"Claude spending limit":         {Anthropic, Answer{Status: 429, Code: "enforced_spend_limit_reached"}, NoCredit},
		"missing model":                 {Google, Answer{Status: 404}, ModelMissing},
		"model that the key cannot see": {OpenAI, Answer{Status: 403, Code: "model_not_found"}, ModelMissing},
		"unknown OpenRouter model":      {OpenRouter, Answer{Status: 400, Text: "acme/none is not a valid model ID"}, ModelMissing},
		"outage":                        {Replicate, Answer{Status: 503}, ProviderDown},
		"overloaded":                    {Anthropic, Answer{Status: 529}, ProviderDown},
		"not reached":                   {TypeSafe, Answer{}, ProviderDown},
		"rate limit":                    {OpenAI, Answer{Status: 429, Code: "rate_limit_exceeded"}, ""},
		"rate limit that names credit": {Replicate, Answer{Status: 429,
			Text: "Request was throttled. Your rate limit is reduced to 6 requests per minute while you have less than $5.0 in credit."}, ""},
		"Google's limit per minute": {Google, Answer{Status: 429, Code: "RATE_LIMIT_EXCEEDED",
			Text: "You exceeded your current quota, please check your plan and billing details."}, ""},
		"bad request": {OpenAI, Answer{Status: 400, Text: "Invalid image."}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			failure := Explain(tc.provider, tc.answer)
			if tc.want == "" {
				if failure != nil {
					t.Fatalf("got %+v, want no reason", failure)
				}
				return
			}
			want := Failure{Reason: tc.want, Provider: tc.provider, KeySetting: KeySettings[tc.provider]}
			if failure == nil || *failure != want || want.KeySetting == "" {
				t.Fatalf("got %+v, want %+v", failure, want)
			}
		})
	}
}
