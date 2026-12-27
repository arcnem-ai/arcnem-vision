import {
	DASHBOARD_REALTIME_REASON,
	type DashboardRealtimeEvent,
	type DashboardRealtimeScope,
	parseDashboardRealtimeEvent,
} from "@arcnem-vision/shared";
import {
	createContext,
	type PropsWithChildren,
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

type APIKeyUsage = { requestCount: number; lastRequest: string };

type DashboardRealtimeContextValue = {
	apiKeyUsage: Record<string, APIKeyUsage>;
	connectionState: DashboardRealtimeConnectionState;
	lastEvent: DashboardRealtimeEvent | null;
	reconnectCount: number;
};

const DashboardRealtimeContext = createContext<DashboardRealtimeContextValue>({
	apiKeyUsage: {},
	connectionState: "disabled",
	lastEvent: null,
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
	const [lastEvent, setLastEvent] = useState<DashboardRealtimeEvent | null>(
		null,
	);
	const [reconnectCount, setReconnectCount] = useState(0);
	// Kept here, because the panel that shows it is not mounted on every tab.
	const [apiKeyUsage, setAPIKeyUsage] = useState<Record<string, APIKeyUsage>>(
		{},
	);
	const hasOpenedRef = useRef(false);

	useEffect(() => {
		setLastEvent(null);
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
			setLastEvent(parsed);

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
	}, [organizationId]);

	return (
		<DashboardRealtimeContext.Provider
			value={{ apiKeyUsage, connectionState, lastEvent, reconnectCount }}
		>
			{children}
		</DashboardRealtimeContext.Provider>
	);
}

export function useDashboardRealtime() {
	return useContext(DashboardRealtimeContext);
}

// Calls the handler once for each new event of the scope, and not for one from
// before the panel was mounted: a panel catches up by itself when it opens.
export function useDashboardRealtimeEvent(
	scope: DashboardRealtimeScope,
	onEvent: (event: DashboardRealtimeEvent) => void,
) {
	const { lastEvent } = useDashboardRealtime();
	const handledEventRef = useRef(lastEvent);
	const handleEvent = useEffectEvent(onEvent);

	useEffect(() => {
		if (lastEvent === handledEventRef.current) return;
		handledEventRef.current = lastEvent;
		if (lastEvent?.scope === scope) handleEvent(lastEvent);
	}, [lastEvent, scope]);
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
