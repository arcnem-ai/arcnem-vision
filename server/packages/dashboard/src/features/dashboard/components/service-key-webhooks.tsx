import type {
	WebhookDelivery,
	WebhookEndpoint,
	WebhookEndpointCreated,
} from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw, Send } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { PartHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FailedNotice, Notice } from "@/components/ui/notice";
import { Status } from "@/components/ui/status";
import {
	createWebhookEndpoint,
	listWebhookDeliveries,
	listWebhookEndpoints,
	resendWebhookDelivery,
	revokeWebhookEndpoint,
} from "@/features/dashboard/server-fns";
import type { StatusMessage } from "@/features/dashboard/types";
import { fullTime } from "@/lib/time";
import { cn, errorMessage, plural } from "@/lib/utils";
import { SecretField } from "./secret-field";

const DELIVERY_PAGE_SIZE = 10;

const deliveryStatus = {
	pending: { kind: "waiting", label: "Pending" },
	delivered: { kind: "done", label: "Delivered" },
	failed: { kind: "failed", label: "Failed" },
	cancelled: { kind: "off", label: "Cancelled" },
} as const satisfies Record<WebhookDelivery["status"], object>;

function lastAttemptSummary(delivery: WebhookDelivery) {
	const last = delivery.attempts.at(-1);
	if (!last) return "Not attempted yet";
	const result = last.httpStatus
		? `HTTP ${last.httpStatus}`
		: last.errorCategory
			? last.errorCategory.replaceAll("_", " ")
			: last.outcome;
	const count = delivery.attempts.length;
	return `${plural(count, "attempt")} · last ${result}`;
}

export function ServiceKeyWebhooks({
	apiKeyId,
	readOnly,
	onSecretChange,
}: {
	apiKeyId: string;
	readOnly: boolean;
	/** True while a signing secret is shown that nobody can see again. */
	onSecretChange: (isShown: boolean) => void;
}) {
	const listEndpointsFn = useServerFn(listWebhookEndpoints);
	const createEndpointFn = useServerFn(createWebhookEndpoint);
	const revokeEndpointFn = useServerFn(revokeWebhookEndpoint);
	const listDeliveriesFn = useServerFn(listWebhookDeliveries);
	const resendDeliveryFn = useServerFn(resendWebhookDelivery);

	const [loading, setLoading] = useState(true);
	const [loadProblem, setLoadProblem] = useState<string | null>(null);
	const [endpoints, setEndpoints] = useState<WebhookEndpoint[]>([]);
	const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [newUrl, setNewUrl] = useState("");
	const [adding, setAdding] = useState(false);
	const [created, setCreated] = useState<WebhookEndpointCreated | null>(null);
	const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [message, setMessage] = useState<StatusMessage | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const [endpointResult, deliveryResult] = await Promise.all([
				listEndpointsFn({ data: { apiKeyId } }),
				listDeliveriesFn({ data: { apiKeyId, limit: DELIVERY_PAGE_SIZE } }),
			]);
			setEndpoints(endpointResult.endpoints);
			setDeliveries(deliveryResult.deliveries);
			setNextCursor(deliveryResult.nextCursor);
			setLoadProblem(null);
		} catch {
			setLoadProblem("The webhooks could not be loaded.");
		} finally {
			setLoading(false);
		}
	}, [apiKeyId, listDeliveriesFn, listEndpointsFn]);

	useEffect(() => {
		void load();
	}, [load]);

	const loadMore = async () => {
		if (!nextCursor) return;
		setBusyId("more");
		try {
			const result = await listDeliveriesFn({
				data: { apiKeyId, limit: DELIVERY_PAGE_SIZE, cursor: nextCursor },
			});
			setDeliveries((current) => [...current, ...result.deliveries]);
			setNextCursor(result.nextCursor);
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorMessage(error, "Older deliveries could not be loaded."),
			});
		} finally {
			setBusyId(null);
		}
	};

	const addEndpoint = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (adding) return;
		setAdding(true);
		setMessage(null);
		try {
			const result = await createEndpointFn({
				data: { apiKeyId, url: newUrl.trim() },
			});
			setCreated(result);
			onSecretChange(true);
			setNewUrl("");
			setEndpoints((current) => [result.endpoint, ...current]);
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorMessage(error, "The webhook could not be added."),
			});
		} finally {
			setAdding(false);
		}
	};

	const revoke = async (endpointId: string) => {
		setBusyId(endpointId);
		setMessage(null);
		try {
			const revoked = await revokeEndpointFn({
				data: { apiKeyId, endpointId },
			});
			setEndpoints((current) =>
				current.map((endpoint) =>
					endpoint.id === revoked.id ? revoked : endpoint,
				),
			);
			setConfirmRevokeId(null);
			setMessage({ tone: "success", text: "Webhook revoked" });
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorMessage(error, "The webhook could not be revoked."),
			});
		} finally {
			setBusyId(null);
		}
	};

	const resend = async (deliveryId: string) => {
		setBusyId(deliveryId);
		setMessage(null);
		try {
			const queued = await resendDeliveryFn({
				data: { apiKeyId, deliveryId },
			});
			setDeliveries((current) =>
				current.map((delivery) =>
					delivery.id === queued.id ? queued : delivery,
				),
			);
			setMessage({ tone: "success", text: "Sending it again" });
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorMessage(error, "The delivery could not be sent again."),
			});
		} finally {
			setBusyId(null);
		}
	};

	const enabledEndpointIds = new Set(
		endpoints
			.filter((endpoint) => endpoint.status === "enabled")
			.map((endpoint) => endpoint.id),
	);
	const endpointUrlById = new Map(
		endpoints.map((endpoint) => [endpoint.id, endpoint.url]),
	);

	if (loadProblem && endpoints.length === 0 && deliveries.length === 0) {
		return (
			<section className="border-t pt-4">
				<PartHead title="Webhooks" />
				<FailedNotice onTryAgain={load}>{loadProblem}</FailedNotice>
			</section>
		);
	}

	return (
		<section className="space-y-4 border-t pt-4">
			<div>
				<PartHead title="Webhooks">
					<Button
						variant="ghost"
						size="sm"
						onClick={() => void load()}
						disabled={loading}
					>
						<RefreshCw className={cn(loading && "animate-spin")} />
						Refresh
					</Button>
				</PartHead>
				{message ? (
					<Notice tone={message.tone} className="mb-3">
						{message.text}
					</Notice>
				) : loadProblem ? (
					<Notice tone="error" className="mb-3">
						{loadProblem}
					</Notice>
				) : null}

				{created ? (
					// The next endpoint waits until this secret is stored.
					<div className="space-y-3 rounded-lg border p-4">
						<div>
							<h4 className="font-semibold">Signing secret</h4>
							<p className="text-sm wrap-anywhere text-secondary-foreground">
								For the receiver at {created.endpoint.url}. Store it now. It is
								only shown once.
							</p>
						</div>
						<SecretField value={created.signingSecret} />
						<Button
							onClick={() => {
								setCreated(null);
								onSecretChange(false);
							}}
						>
							Done
						</Button>
					</div>
				) : readOnly ? null : (
					<form
						className="flex flex-col gap-2 sm:flex-row"
						onSubmit={(event) => void addEndpoint(event)}
					>
						<Input
							aria-label="Address of the new webhook"
							type="url"
							value={newUrl}
							onChange={(event) => setNewUrl(event.target.value)}
							placeholder="https://example.com/webhooks/vision"
							disabled={adding}
						/>
						<Button
							type="submit"
							variant="outline"
							disabled={adding || newUrl.trim().length === 0}
						>
							{adding ? "Adding..." : "Add webhook"}
						</Button>
					</form>
				)}
				{endpoints.length === 0 ? (
					<p className="py-3 text-sm text-muted-foreground">
						{loading ? "Loading..." : "No webhooks yet"}
					</p>
				) : (
					<ul>
						{endpoints.map((endpoint) => (
							<li
								key={endpoint.id}
								className="flex flex-wrap items-center justify-between gap-2 border-b py-2"
							>
								<div className="min-w-0">
									<p className="truncate text-sm">{endpoint.url}</p>
									<p className="text-sm text-muted-foreground tabular-nums">
										Added {fullTime(endpoint.createdAt)}
										{endpoint.revokedAt
											? ` · revoked ${fullTime(endpoint.revokedAt)}`
											: ""}
									</p>
								</div>
								<div className="flex items-center gap-2">
									<Status kind={endpoint.status === "enabled" ? "done" : "off"}>
										{endpoint.status === "enabled" ? "Enabled" : "Revoked"}
									</Status>
									{endpoint.status === "enabled" && !readOnly ? (
										confirmRevokeId === endpoint.id ? (
											<>
												<Button
													size="sm"
													onClick={() => void revoke(endpoint.id)}
													disabled={busyId === endpoint.id}
												>
													{busyId === endpoint.id
														? "Revoking..."
														: "Confirm revoke"}
												</Button>
												<Button
													size="sm"
													variant="ghost"
													onClick={() => setConfirmRevokeId(null)}
												>
													Keep
												</Button>
											</>
										) : (
											<Button
												size="sm"
												variant="outline"
												onClick={() => setConfirmRevokeId(endpoint.id)}
											>
												Revoke
											</Button>
										)
									) : null}
								</div>
							</li>
						))}
					</ul>
				)}
			</div>

			<div>
				<h3 className="border-b pb-2 text-sm font-semibold">Deliveries</h3>
				{deliveries.length === 0 ? (
					<p className="py-3 text-sm text-muted-foreground">
						{loading ? "Loading..." : "Nothing sent yet"}
					</p>
				) : (
					<ul>
						{deliveries.map((delivery) => {
							// A resend supersedes any earlier request, so it is always safe.
							const canResend =
								!readOnly && enabledEndpointIds.has(delivery.endpointId);
							const status = deliveryStatus[delivery.status];
							return (
								<li
									key={delivery.id}
									className="flex flex-wrap items-center justify-between gap-2 border-b py-2"
								>
									<div className="min-w-0">
										<div className="flex flex-wrap items-center gap-x-3">
											<Status kind={status.kind}>{status.label}</Status>
											<span className="text-sm">{delivery.eventType}</span>
										</div>
										<p className="text-sm wrap-anywhere text-muted-foreground tabular-nums">
											Execution {delivery.executionId} ·{" "}
											{lastAttemptSummary(delivery)} ·{" "}
											{fullTime(delivery.createdAt)}
										</p>
										<p className="truncate text-sm text-muted-foreground">
											{endpointUrlById.get(delivery.endpointId) ??
												delivery.endpointId}
										</p>
									</div>
									{canResend ? (
										<Button
											size="sm"
											variant="outline"
											onClick={() => void resend(delivery.id)}
											disabled={busyId === delivery.id}
										>
											<Send />
											{busyId === delivery.id ? "Resending..." : "Resend"}
										</Button>
									) : null}
								</li>
							);
						})}
					</ul>
				)}
				{nextCursor ? (
					<Button
						variant="ghost"
						size="sm"
						className="mt-2"
						onClick={() => void loadMore()}
						disabled={busyId === "more"}
					>
						{busyId === "more" ? "Loading..." : "Show older deliveries"}
					</Button>
				) : null}
			</div>
		</section>
	);
}
