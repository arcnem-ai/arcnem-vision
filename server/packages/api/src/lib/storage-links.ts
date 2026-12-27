// Takes the signature off every signed storage link in a JSON value, so a stored
// copy still names the object but does not open it. The agents do the same for
// the run state they store (models/shared/s3).
export function withoutSignatures<T>(value: T): T {
	return JSON.parse(
		JSON.stringify(value).replace(
			/(https?:\/\/[^\s"'<>\\?]*)\?[^\s"'<>\\]*/gi,
			(link, object: string) => (/x-amz-/i.test(link) ? object : link),
		),
	);
}
