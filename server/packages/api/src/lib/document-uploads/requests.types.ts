export type ParsedPresignRequest = {
	contentType: string;
	size: number;
	visibility?: "private" | "org" | "public";
};

export type ParsedAckRequest = {
	objectKey: string;
};
