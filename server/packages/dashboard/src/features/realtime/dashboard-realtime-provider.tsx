import {
	DASHBOARD_REALTIME_REASON,
	type DashboardRealtimeEvent,
	type DashboardRealtimeScope,
	parseDashboardRealtimeEvent,
} from "@arcnem-vision/shared";
import {
	createContext,
	type PropsWithChildren,
	useCallback,
	useContext,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";

type DashboardRealtimeConnectionState =
	| "disabled"
	| "connecting"
	| "open"
	| "error";

type EventListener = (event: DashboardRealtimeEvent) => void;

type APIKeyUsage = { requestCount: number; lastRequest: string };

type DashboardRealtimeContextValue = {
	apiKeyUsage: Record<string, APIKeyUsage>;
	connectionState: DashboardRealtimeConnectionState;
	/** Calls the listener for every event until the returned function is called. */
	listen: (listener: EventListener) => () => void;
	reconnectCount: number;
};

const DashboardRealtimeContext = createContext<DashboardRealtimeContextValue>({
	apiKeyUsage: {},
	connectionState: "disabled",
	listen: () => () => {},
	reconnectCount: 0,
});

// Events and loader data can arrive in any order; the later request counts.
export function withLatestUsage<
	T extends { requestCount: number; lastRequest: string | null },
>(apiKey: T, usage: APIKeyUsage | undefined): T {
	if (
		!usage ||
		(apiKey.lastRequest &&
			Date.parse(apiKey.lastRequest) >= Date.parse(usage.lastRequest))
	) {
		return apiKey;
	}
	return { ...apiKey, ...usage };
}

export function DashboardRealtimeProvider({
	children,
	organizationId,
}: PropsWithChildren<{
	organizationId: string | null;
}>) {
	const [connectionState, setConnectionState] =
		useState<DashboardRealtimeConnectionState>(
			organizationId ? "connecting" : "disabled",
		);
	// Not a state: React keeps only the last of two changes before a render.
	const [listeners] = useState(() => new Set<EventListener>());
	const listen = useCallback(
		(listener: EventListener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		[listeners],
	);
	const [reconnectCount, setReconnectCount] = useState(0);
	// Kept here, because the panel that shows it is not mounted on every tab.
	const [apiKeyUsage, setAPIKeyUsage] = useState<Record<string, APIKeyUsage>>(
		{},
	);
	const hasOpenedRef = useRef(false);

	useEffect(() => {
		setReconnectCount(0);
		setAPIKeyUsage({});
		hasOpenedRef.current = false;

		if (!organizationId) {
			setConnectionState("disabled");
			return;
		}

		setConnectionState("connecting");
		const eventSource = new EventSource("/api/realtime/dashboard");

		eventSource.onopen = () => {
			setConnectionState("open");
			if (hasOpenedRef.current) {
				setReconnectCount((count) => count + 1);
				return;
			}
			hasOpenedRef.current = true;
		};

		eventSource.onerror = () => {
			setConnectionState("error");
		};

		const handleDashboardEvent = (event: Event) => {
			const message = event as MessageEvent<string>;
			const parsed = parseDashboardRealtimeEvent(message.data);
			if (!parsed || parsed.organizationId !== organizationId) {
				return;
			}
			for (const listener of [...listeners]) listener(parsed);

			const { apiKeyId, occurredAt, requestCount } = parsed;
			if (
				parsed.reason === DASHBOARD_REALTIME_REASON.apiKeyUsed &&
				apiKeyId &&
				requestCount !== undefined
			) {
				setAPIKeyUsage((current) => ({
					...current,
					[apiKeyId]: withLatestUsage(
						{ requestCount, lastRequest: occurredAt },
						current[apiKeyId],
					),
				}));
			}
		};

		eventSource.addEventListener("dashboard-event", handleDashboardEvent);

		return () => {
			eventSource.removeEventListener("dashboard-event", handleDashboardEvent);
			eventSource.close();
		};
	}, [organizationId, listeners]);

	return (
		<DashboardRealtimeContext.Provider
			value={{ apiKeyUsage, connectionState, listen, reconnectCount }}
		>
			{children}
		</DashboardRealtimeContext.Provider>
	);
}

export function useDashboardRealtime() {
	return useContext(DashboardRealtimeContext);
}

// Calls the handler once for each event of the scope while the panel is mounted.
// A panel loads by itself when it opens.
export function useDashboardRealtimeEvent(
	scope: DashboardRealtimeScope,
	onEvent: (event: DashboardRealtimeEvent) => void,
) {
	const { listen } = useDashboardRealtime();
	const handleEvent = useEffectEvent(onEvent);

	useEffect(
		() =>
			listen((event) => {
				if (event.scope === scope) handleEvent(event);
			}),
		[listen, scope],
	);
}

// Calls the handler once after each reconnect, to catch up on missed events.
export function useDashboardRealtimeReconnect(onReconnect: () => void) {
	const { reconnectCount } = useDashboardRealtime();
	const handledCountRef = useRef(reconnectCount);
	const handleReconnect = useEffectEvent(onReconnect);

	useEffect(() => {
		if (reconnectCount === handledCountRef.current) return;
		handledCountRef.current = reconnectCount;
		if (reconnectCount > 0) handleReconnect();
	}, [reconnectCount]);
}
