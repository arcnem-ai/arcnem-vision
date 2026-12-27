import { AwsClient } from "aws4fetch";
import { S3Client } from "bun";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { getAPIEnvVar } from "@/env/getAPIEnvVar";

let s3Client: S3Client | null = null;

const buildVirtualHostedEndpoint = (
	endpoint: string,
	bucket: string,
): string => {
	const url = new URL(endpoint);
	if (!url.hostname.startsWith(`${bucket}.`)) {
		url.hostname = `${bucket}.${url.hostname}`;
	}

	return url.toString().replace(/\/$/, "");
};

export const getS3Client = (): S3Client => {
	if (!s3Client) {
		const S3_ACCESS_KEY_ID = getAPIEnvVar("S3_ACCESS_KEY_ID");
		const S3_SECRET_ACCESS_KEY = getAPIEnvVar("S3_SECRET_ACCESS_KEY");
		const S3_BUCKET = getAPIEnvVar("S3_BUCKET");
		const S3_ENDPOINT = getAPIEnvVar("S3_ENDPOINT");
		const S3_REGION = getAPIEnvVar("S3_REGION");
		const usePathStyle = process.env[API_ENV_VAR.S3_USE_PATH_STYLE] === "true";

		s3Client = new S3Client({
			accessKeyId: S3_ACCESS_KEY_ID,
			secretAccessKey: S3_SECRET_ACCESS_KEY,
			bucket: S3_BUCKET,
			endpoint: usePathStyle
				? S3_ENDPOINT
				: buildVirtualHostedEndpoint(S3_ENDPOINT, S3_BUCKET),
			region: S3_REGION,
			virtualHostedStyle: !usePathStyle,
		});
	}

	return s3Client;
};

// Bun's client can neither sign the headers of a link nor copy an object.
const getSigningClient = () =>
	new AwsClient({
		accessKeyId: getAPIEnvVar("S3_ACCESS_KEY_ID"),
		secretAccessKey: getAPIEnvVar("S3_SECRET_ACCESS_KEY"),
		region: getAPIEnvVar("S3_REGION"),
		service: "s3",
		// The caller decides about a retry.
		retries: 0,
	});

const encodeKey = (objectKey: string) =>
	objectKey.split("/").map(encodeURIComponent).join("/");

const objectUrl = (objectKey: string) => {
	const endpoint = getAPIEnvVar("S3_ENDPOINT").replace(/\/$/, "");
	const bucket = getAPIEnvVar("S3_BUCKET");
	const base =
		process.env[API_ENV_VAR.S3_USE_PATH_STYLE] === "true"
			? `${endpoint}/${bucket}`
			: buildVirtualHostedEndpoint(endpoint, bucket);
	return new URL(`${base}/${encodeKey(objectKey)}`);
};

/** A link that stores one object of exactly this type and size. */
export const presignUpload = async (
	objectKey: string,
	object: { contentType: string; size: number },
	expiresInSeconds: number,
) => {
	const url = objectUrl(objectKey);
	url.searchParams.set("X-Amz-Expires", String(expiresInSeconds));
	const signed = await getSigningClient().sign(url.toString(), {
		method: "PUT",
		headers: {
			"content-type": object.contentType,
			"content-length": String(object.size),
		},
		aws: { signQuery: true, allHeaders: true },
	});
	return signed.url;
};

/** Copies an object inside the bucket. A missing one fails as NoSuchKey. */
export const copyObject = async (
	from: string,
	to: string,
	signal: AbortSignal,
) => {
	const response = await getSigningClient().fetch(objectUrl(to).toString(), {
		method: "PUT",
		headers: {
			"x-amz-copy-source": `/${getAPIEnvVar("S3_BUCKET")}/${encodeKey(from)}`,
		},
		signal,
	});
	// A copy can also fail after the storage has answered 200.
	const body = await response.text();
	if (response.ok && body.includes("<CopyObjectResult")) return;
	const code = body.match(/<Code>(\w+)<\/Code>/)?.[1];
	throw Object.assign(
		new Error(`Copy failed with status ${response.status} ${code ?? ""}`),
		{ code },
	);
};
