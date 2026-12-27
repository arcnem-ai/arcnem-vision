package enums

type ModelProvider = string

const (
	ModelProviderOpenAI     ModelProvider = "OPENAI"
	ModelProviderAnthropic  ModelProvider = "ANTHROPIC"
	ModelProviderGoogle     ModelProvider = "GOOGLE"
	ModelProviderTypeSafe   ModelProvider = "TYPESAFE"
	ModelProviderOpenRouter ModelProvider = "OPENROUTER"
)
