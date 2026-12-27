import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
	type DashboardRealtimeReason,
} from "@arcnem-vision/shared";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
	countNew,
	isEmpty,
	updateInPlace,
} from "@/features/overview/overview-lines";
import { getOverview } from "@/features/overview/server/overview-data";
import type { Overview } from "@/features/overview/types";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { startOfToday } from "@/lib/time";

export const FIRST_NEEDS = 5;
const ALL_NEEDS = 100;
const REFRESH_EVERY_MS = 1000;

// The last answer, so that coming back to the overview shows it at once. Only the
// browser sets it.
let lastAnswer: { organizationId: string; overview: Overview } | null = null;

/**
 * The overview, kept current without moving what the person looks at. The state
 * of a shown line changes in its place. New lines wait in `newCount` until the
 * person asks for them, looks away, or sees nothing that could move. `overview`
 * is null until the first answer.
 */
export function useOverview(organizationId: string) {
	const router = useRouter();
	const fetchOverview = useServerFn(getOverview);
	const [latest, setLatest] = useState(() =>
		lastAnswer?.organizationId === organizationId ? lastAnswer.overview : null,
	);
	const [shown, setShown] = useState(latest);
	const [isStale, setIsStale] = useState(false);
	const needsLimitRef = useRef(FIRST_NEEDS);
	const requestIdRef = useRef(0);
	const answeredIdRef = useRef(0);
	// The request that the person asked for, until an answer as new as it.
	const askedIdRef = useRef<number | null>(null);
	const lastRefreshRef = useRef(0);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	// Pictures that this person just added: they do not wait.
	const expectedRef = useRef(new Set<string>());
	const reviewedRef = useRef(new Set<string>());

	const apply = useEffectEvent((next: Overview, isAskedFor = false) => {
		const expected = [...next.needsPerson.results, ...next.read.results]
			.map((line) => line.document?.id ?? "")
			.filter((id) => expectedRef.current.has(id));
		for (const id of expected) expectedRef.current.delete(id);

		const isFree =
			!shown || isAskedFor || expected.length > 0 || document.hidden;
		const updated = isFree
			? next
			: updateInPlace(shown, next, reviewedRef.current);
		setLatest(next);
		setShown(isEmpty(updated) ? next : updated);
	});

	const refresh = async ({ isAskedFor = false } = {}) => {
		const requestId = ++requestIdRef.current;
		if (isAskedFor) askedIdRef.current = requestId;
		lastRefreshRef.current = Date.now();
		try {
			const next = await fetchOverview({
				data: {
					organizationId,
					startOfToday: startOfToday().toISOString(),
					needsLimit: needsLimitRef.current,
				},
			});
			// Only an older answer is dropped: waiting for the newest would show
			// nothing when requests start faster than they are answered.
			if (requestId <= answeredIdRef.current) return;
			if (!next) {
				// The page shows the active organization after this.
				await router.invalidate();
				if (requestIdRef.current === requestId) setIsStale(true);
				return;
			}
			answeredIdRef.current = requestId;
			const isAsked =
				askedIdRef.current !== null && requestId >= askedIdRef.current;
			if (isAsked) askedIdRef.current = null;
			setIsStale(false);
			lastAnswer = { organizationId, overview: next };
			apply(next, isAsked);
		} catch {
			if (requestIdRef.current === requestId) setIsStale(true);
		}
	};

	// A busy organization finishes many runs in a second.
	const refreshSoon = useEffectEvent(() => {
		if (timerRef.current) return;
		const wait = lastRefreshRef.current + REFRESH_EVERY_MS - Date.now();
		timerRef.current = setTimeout(
			() => {
				timerRef.current = null;
				void refresh();
			},
			Math.max(0, wait),
		);
	});

	useEffect(
		() => () => {
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = null;
			requestIdRef.current += 1;
			answeredIdRef.current = requestIdRef.current;
		},
		[],
	);

	const noteReview = (reason: DashboardRealtimeReason, runId: string) => {
		if (reason === DASHBOARD_REALTIME_REASON.runReviewed) {
			reviewedRef.current.add(runId);
		} else if (reason === DASHBOARD_REALTIME_REASON.runReviewUndone) {
			reviewedRef.current.delete(runId);
		}
	};

	const loadFirst = useEffectEvent(() => void refresh({ isAskedFor: true }));
	useEffect(() => loadFirst(), []);

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, (event) => {
		const { reason, runId } = event;
		if (reason === DASHBOARD_REALTIME_REASON.runStepChanged) return;
		if (runId) noteReview(reason, runId);
		refreshSoon();
	});
	// A description can name a picture, and the first picture ends "No pictures".
	useDashboardRealtimeEvent(
		DASHBOARD_REALTIME_SCOPE.documents,
		({ reason }) => {
			if (
				reason === DASHBOARD_REALTIME_REASON.descriptionUpserted ||
				(reason === DASHBOARD_REALTIME_REASON.documentCreated &&
					!latest?.hasPictures)
			) {
				refreshSoon();
			}
		},
	);
	useDashboardRealtimeReconnect(() => refreshSoon());

	const showNew = () => setShown(latest);
	const tidyWhenHidden = useEffectEvent(() => {
		if (document.hidden) showNew();
	});
	useEffect(() => {
		document.addEventListener("visibilitychange", tidyWhenHidden);
		return () =>
			document.removeEventListener("visibilitychange", tidyWhenHidden);
	}, []);

	return {
		overview: shown,
		newCount: shown && latest ? countNew(shown, latest) : 0,
		isStale,
		refresh: () => refresh(),
		showNew,
		showAllNeeds: () => {
			needsLimitRef.current = ALL_NEEDS;
			return refresh({ isAskedFor: true });
		},
		/** The person of this page finished a review, or took it back. */
		showReview: (runId: string, looksRight: boolean) => {
			noteReview(
				looksRight
					? DASHBOARD_REALTIME_REASON.runReviewed
					: DASHBOARD_REALTIME_REASON.runReviewUndone,
				runId,
			);
			return refresh({ isAskedFor: !looksRight });
		},
		expectPictures: (documentIds: string[]) => {
			for (const id of documentIds) expectedRef.current.add(id);
			refreshSoon();
		},
	};
}
