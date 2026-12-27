import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { useIsMounted } from "@/lib/use-is-mounted";

const GATHER_MS = 1000;

/**
 * Collects what the events of one second ask for, and hands it over once. While
 * nobody can see the panel it waits, and hands over when the panel is seen again.
 */
export function useGathered<T>(
	onGathered: (items: ReadonlySet<T>) => void,
	/** False while the panel is covered by another one. */
	isShown = true,
): (item: T) => void {
	const isMounted = useIsMounted();
	const itemsRef = useRef(new Set<T>());
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const handOver = useEffectEvent(() => {
		if (!isShown || document.hidden || itemsRef.current.size === 0) return;
		const items = itemsRef.current;
		itemsRef.current = new Set();
		onGathered(items);
	});

	useEffect(() => {
		if (isShown) handOver();
	}, [isShown]);

	useEffect(() => {
		const onVisibilityChange = () => handOver();
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = null;
		};
	}, []);

	return useCallback(
		(item: T) => {
			// An answer can arrive after the panel is gone.
			if (!isMounted()) return;
			itemsRef.current.add(item);
			timerRef.current ??= setTimeout(() => {
				timerRef.current = null;
				handOver();
			}, GATHER_MS);
		},
		[isMounted],
	);
}

/**
 * Refreshes the changed items of a list with at most two requests: its newest
 * page when that can answer for several, and one item. The rest asks again.
 */
export async function refreshChanged(
	ids: string[],
	{
		isPageAsked,
		loadPage,
		loadOne,
		askAgain,
		isMounted,
	}: {
		/** True when something new belongs on the page. */
		isPageAsked: boolean;
		/** Gives the IDs on the page, or null when it did not load. Null when the list has no such page. */
		loadPage: (() => Promise<string[] | null>) | null;
		loadOne: (id: string) => Promise<unknown>;
		askAgain: (id: string) => void;
		/** Nothing more is asked for a panel that is gone. */
		isMounted: () => boolean;
	},
) {
	let left = ids;
	if (loadPage && (isPageAsked || ids.length > 1)) {
		const loaded = new Set(await loadPage());
		if (!isMounted()) return;
		left = ids.filter((id) => !loaded.has(id));
	}
	const [next, ...later] = left;
	for (const id of later) askAgain(id);
	if (next) await loadOne(next);
}
