package enums

type ModelProvider = string

const (
	ModelProviderOpenAI     ModelProvider = "OPENAI"
	ModelProviderAnthropic  ModelProvider = "ANTHROPIC"
	ModelProviderTypeSafe   ModelProvider = "TYPESAFE"
	ModelProviderOpenRouter ModelProvider = "OPENROUTER"
)
