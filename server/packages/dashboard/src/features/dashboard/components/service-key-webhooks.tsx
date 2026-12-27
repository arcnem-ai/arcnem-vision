"use client";

import type {
	WebhookDelivery,
	WebhookEndpoint,
	WebhookEndpointCreated,
} from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown, Copy, RefreshCw, Send, Webhook } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Status } from "@/components/ui/status";
import {
	createWebhookEndpoint,
	listWebhookDeliveries,
	listWebhookEndpoints,
	resendWebhookDelivery,
	revokeWebhookEndpoint,
} from "@/features/dashboard/server-fns";
import type { StatusMessage } from "@/features/dashboard/types";
import { cn } from "@/lib/utils";

const DELIVERY_PAGE_SIZE = 10;

const deliveryStatus = {
	pending: { kind: "waiting", label: "Pending" },
	delivered: { kind: "done", label: "Delivered" },
	failed: { kind: "failed", label: "Failed" },
	cancelled: { kind: "off", label: "Cancelled" },
} as const satisfies Record<WebhookDelivery["status"], object>;

function errorText(error: unknown, fallback: string) {
	return error instanceof Error && error.message ? error.message : fallback;
}

function formatWhen(iso: string) {
	return new Date(iso).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

function lastAttemptSummary(delivery: WebhookDelivery) {
	const last = delivery.attempts.at(-1);
	if (!last) return "Not attempted yet";
	const result = last.httpStatus
		? `HTTP ${last.httpStatus}`
		: last.errorCategory
			? last.errorCategory.replaceAll("_", " ")
			: last.outcome;
	const count = delivery.attempts.length;
	return `${count} ${count === 1 ? "attempt" : "attempts"} · last ${result}`;
}

function SigningSecretNotice({
	created,
	onDismiss,
}: {
	created: WebhookEndpointCreated;
	onDismiss: () => void;
}) {
	const [copied, setCopied] = useState(false);
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(created.signingSecret);
			setCopied(true);
		} catch {
			setCopied(false);
		}
	};
	return (
		<div className="space-y-3 rounded-md border p-3">
			<div>
				<p className="font-semibold">Signing secret</p>
				<p className="text-sm wrap-anywhere text-secondary-foreground">
					Give this to the receiver for {created.endpoint.url}. It is only shown
					once.
				</p>
			</div>
			<code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 text-sm">
				{created.signingSecret}
			</code>
			<div className="flex gap-2">
				<Button variant="outline" onClick={() => void copy()}>
					<Copy />
					{copied ? "Copied" : "Copy secret"}
				</Button>
				<Button onClick={onDismiss}>Done</Button>
			</div>
		</div>
	);
}

export function ServiceKeyWebhooks({
	apiKeyId,
	readOnly,
}: {
	apiKeyId: string;
	readOnly: boolean;
}) {
	const listEndpointsFn = useServerFn(listWebhookEndpoints);
	const createEndpointFn = useServerFn(createWebhookEndpoint);
	const revokeEndpointFn = useServerFn(revokeWebhookEndpoint);
	const listDeliveriesFn = useServerFn(listWebhookDeliveries);
	const resendDeliveryFn = useServerFn(resendWebhookDelivery);

	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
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
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorText(error, "Failed to load webhooks."),
			});
		} finally {
			setLoading(false);
		}
	}, [apiKeyId, listDeliveriesFn, listEndpointsFn]);

	useEffect(() => {
		if (open) void load();
	}, [open, load]);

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
				text: errorText(error, "Failed to load more deliveries."),
			});
		} finally {
			setBusyId(null);
		}
	};

	// Each signing secret is shown once, so a new endpoint waits until the current
	// secret has been dismissed.
	const addLocked = readOnly || adding || created !== null;

	const addEndpoint = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (addLocked) return;
		setAdding(true);
		setMessage(null);
		try {
			const result = await createEndpointFn({
				data: { apiKeyId, url: newUrl.trim() },
			});
			setCreated(result);
			setNewUrl("");
			setEndpoints((current) => [result.endpoint, ...current]);
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorText(error, "Failed to add webhook endpoint."),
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
			setMessage({ tone: "success", text: "Endpoint revoked." });
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorText(error, "Failed to revoke webhook endpoint."),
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
			setMessage({ tone: "success", text: "Delivery queued to resend." });
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorText(error, "Failed to resend webhook delivery."),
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

	return (
		<div className="border-t pt-2">
			<button
				type="button"
				onClick={() => setOpen((current) => !current)}
				aria-expanded={open}
				className="flex w-full items-center gap-2 rounded-sm py-1 text-left text-sm font-medium"
			>
				<Webhook className="text-muted-foreground" />
				Webhooks
				<ChevronDown
					className={cn(
						"ml-auto text-muted-foreground transition-transform",
						open && "rotate-180",
					)}
				/>
			</button>

			{open ? (
				<div className="space-y-4 pt-3">
					<p className="text-sm text-muted-foreground">
						Signed workflow.completed and workflow.failed events for executions
						started with this key.
					</p>

					{message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

					{created ? (
						<SigningSecretNotice
							created={created}
							onDismiss={() => setCreated(null)}
						/>
					) : null}

					<form
						className="flex flex-col gap-2 sm:flex-row"
						onSubmit={(event) => void addEndpoint(event)}
					>
						<Input
							id={`webhook-url-${apiKeyId}`}
							aria-label="Webhook endpoint URL"
							type="url"
							value={newUrl}
							onChange={(event) => setNewUrl(event.target.value)}
							placeholder="https://example.com/webhooks/vision"
							disabled={addLocked}
						/>
						<Button
							type="submit"
							variant="outline"
							disabled={addLocked || newUrl.trim().length === 0}
						>
							{adding ? "Adding..." : "Add endpoint"}
						</Button>
					</form>
					{created ? (
						<p className="text-sm text-muted-foreground">
							Store the signing secret above and click Done before adding
							another endpoint.
						</p>
					) : null}

					<div>
						<div className="flex items-center justify-between border-b pb-1">
							<h3 className="text-sm font-semibold">Endpoints</h3>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => void load()}
								disabled={loading}
							>
								<RefreshCw className={cn(loading && "animate-spin")} />
								Refresh
							</Button>
						</div>
						{endpoints.length === 0 ? (
							<p className="py-3 text-sm text-muted-foreground">
								{loading ? "Loading..." : "No endpoints yet."}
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
												Added {formatWhen(endpoint.createdAt)}
												{endpoint.revokedAt
													? ` · revoked ${formatWhen(endpoint.revokedAt)}`
													: ""}
											</p>
										</div>
										<div className="flex items-center gap-2">
											<Status
												kind={endpoint.status === "enabled" ? "done" : "off"}
											>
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
						<h3 className="border-b pb-2 text-sm font-semibold">
							Recent deliveries
						</h3>
						{deliveries.length === 0 ? (
							<p className="py-3 text-sm text-muted-foreground">
								{loading
									? "Loading..."
									: "No deliveries yet. They appear when an execution started with this key finishes."}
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
													{formatWhen(delivery.createdAt)}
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
				</div>
			) : null}
		</div>
	);
}
