type Send = (
	url: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

export type RetryOptions = {
	/** The first wait; each later one is twice as long. */
	retryDelayMs?: number;
	/** No attempt starts later than this after the first one. */
	retryWindowMs?: number;
};

/** No response came from the provider. The SDKs keep it as an error's cause. */
export class ProviderUnreachableError extends Error {
	constructor(cause: unknown) {
		super("The model provider could not be reached.", { cause });
		this.name = "ProviderUnreachableError";
	}
}

const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 1_500;
const RETRY_WINDOW_MS = 20_000;

// 529 is Anthropic's "overloaded", its equivalent of a 503.
const TRANSIENT_STATUSES = [408, 429, 500, 502, 503, 504, 529];

async function isTransient(response: Response) {
	if (!TRANSIENT_STATUSES.includes(response.status)) return false;
	if (response.status !== 429) return true;
	// OpenAI has no credit left, or Google's daily quota is used up. No wait
	// changes that.
	const text = await response.clone().text();
	return !/insufficient_quota|quota_exceeded/.test(text);
}

function readRetryAfterMs(response: Response | undefined) {
	const value = response?.headers.get("retry-after");
	if (!value) return 0;
	const seconds = Number(value);
	const wait = Number.isNaN(seconds)
		? Date.parse(value) - Date.now()
		: seconds * 1_000;
	return Number.isNaN(wait) ? 0 : Math.max(wait, 0);
}

function wait(ms: number, signal: AbortSignal | null | undefined) {
	return new Promise<void>((resolve, reject) => {
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		if (signal?.aborted) stop();
		else signal?.addEventListener("abort", stop, { once: true });
	});
}

/**
 * Tries a request to a model provider again while a person waits for the answer.
 * LangChain's own retries go on for more than a minute, and the providers' SDKs
 * retry under them, so both are off and every provider gets these.
 */
export function createRetryingFetch(
	send: Send,
	{
		retryDelayMs = RETRY_DELAY_MS,
		retryWindowMs = RETRY_WINDOW_MS,
	}: RetryOptions = {},
): Send {
	return async (url, init) => {
		const startedAt = Date.now();
		for (let attempt = 1; ; attempt++) {
			let response: Response | undefined;
			let failure: unknown;
			try {
				response = await send(url, init);
			} catch (error) {
				if (init?.signal?.aborted) throw error;
				failure = error;
			}
			const delay = Math.max(
				retryDelayMs * 2 ** (attempt - 1),
				readRetryAfterMs(response),
			);
			const isLast =
				attempt === MAX_ATTEMPTS ||
				Date.now() - startedAt + delay > retryWindowMs;
			if (response && (isLast || !(await isTransient(response))))
				return response;
			if (!response && isLast) throw new ProviderUnreachableError(failure);
			await response?.body?.cancel();
			await wait(delay, init?.signal);
		}
	};
}
