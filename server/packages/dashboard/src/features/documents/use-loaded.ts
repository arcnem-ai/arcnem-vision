import {
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";

/**
 * Loads once when it is mounted and again with `reload`. The data stays while it
 * loads again, and an older answer never replaces a newer one.
 */
export function useLoaded<T>(load: () => Promise<T>, failure: string) {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(true);
	const requestRef = useRef(0);

	const start = useEffectEvent(async () => {
		const request = ++requestRef.current;
		setIsLoading(true);
		try {
			const loaded = await load();
			if (requestRef.current !== request) return;
			setData(loaded);
			setError(null);
		} catch {
			if (requestRef.current === request) setError(failure);
		} finally {
			if (requestRef.current === request) setIsLoading(false);
		}
	});
	const [reloads, setReloads] = useState(0);
	const reload = useCallback(() => setReloads((count) => count + 1), []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: each reload starts again
	useEffect(() => {
		void start();
	}, [reloads]);

	return { data, setData, error, isLoading, reload };
}
