import {
	createDashboardRealtimeEvent,
	DASHBOARD_REALTIME_REASON,
	type DashboardRealtimeEventInput,
	getDashboardRealtimeChannel,
	serializeDashboardRealtimeEvent,
} from "@arcnem-vision/shared";
import { getRedisClient } from "@/clients/redis";
import type { APIKeyUsage, VerifiedAPIKey } from "./api-keys";

/** What an event of a run says about its documents: the only one, or nothing. */
export const onlyDocumentId = (documentIds: string[]) =>
	documentIds.length === 1 ? documentIds[0] : undefined;

export async function publishDashboardRealtimeEvent(
	input: DashboardRealtimeEventInput,
): Promise<void> {
	try {
		await getRedisClient().publish(
			getDashboardRealtimeChannel(input.organizationId),
			serializeDashboardRealtimeEvent(input),
		);
	} catch (error) {
		console.error("Failed to publish dashboard realtime event", error);
	}
}

export function publishAPIKeyUsedRealtimeEvent({
	apiKey,
	usage,
}: {
	apiKey: Pick<VerifiedAPIKey, "id" | "organizationId">;
	usage: APIKeyUsage;
}): void {
	void publishDashboardRealtimeEvent(
		createDashboardRealtimeEvent({
			reason: DASHBOARD_REALTIME_REASON.apiKeyUsed,
			organizationId: apiKey.organizationId,
			apiKeyId: apiKey.id,
			occurredAt: usage.lastRequest.toISOString(),
			requestCount: usage.requestCount,
		}),
	);
}
