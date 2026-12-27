export type ParsedPresignRequest = {
	contentType: string;
	size: number;
	// Cleaned, or null when the client sent none.
	fileName: string | null;
	visibility?: "private" | "org" | "public";
};

export type ParsedAckRequest = {
	objectKey: string;
};
