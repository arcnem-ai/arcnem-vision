import { fetchServerSentEvents, useChat } from "@tanstack/ai-react";
import {
	Loader2,
	MessageSquare,
	RefreshCcw,
	SendHorizonal,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import type { DocumentChatCitation } from "@/features/documents-chat/types";
import { assistantSourcesEventSchema } from "@/features/documents-chat/types";
import { cn } from "@/lib/utils";

const starterPrompts = [
	"What themes show up across the recent documents?",
	"Do any documents mention serial numbers or IDs?",
	"Which documents look most relevant to onboarding or instructions?",
];

function messageText(parts: Array<{ type: string; content?: unknown }>) {
	return parts
		.filter((part) => part.type === "text" && typeof part.content === "string")
		.map((part) => part.content)
		.join("");
}

function CitationCard({ citation }: { citation: DocumentChatCitation }) {
	return (
		<div className="border-l pl-3 text-sm">
			<div className="flex flex-wrap items-center gap-2">
				<p className="font-medium">{citation.label}</p>
				<Badge>{citation.projectName}</Badge>
				{citation.apiKeyName ? <Badge>{citation.apiKeyName}</Badge> : null}
			</div>
			<p className="text-muted-foreground">Matched in {citation.matchReason}</p>
			<p className="mt-1 text-secondary-foreground">{citation.excerpt}</p>
		</div>
	);
}

export function DocumentCollectionChat({
	organizationId,
	organizationName,
	isLauncherHidden,
}: {
	organizationId: string;
	organizationName: string;
	isLauncherHidden: boolean;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const [conversationId] = useState(() => crypto.randomUUID());
	const [citationsByMessageId, setCitationsByMessageId] = useState<
		Record<string, DocumentChatCitation[]>
	>({});
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	const scope = useMemo(
		() => ({
			kind: "organization" as const,
			organizationId,
		}),
		[organizationId],
	);

	const { messages, sendMessage, isLoading, error, setMessages } = useChat({
		connection: fetchServerSentEvents("/api/documents/chat", {
			credentials: "include",
		}),
		body: {
			conversationId,
			scope,
		},
		onCustomEvent: (eventType, data) => {
			if (eventType !== "assistant_sources") {
				return;
			}

			const parsed = assistantSourcesEventSchema.safeParse(data);
			if (!parsed.success) {
				return;
			}

			setCitationsByMessageId((current) => ({
				...current,
				[parsed.data.messageId]: parsed.data.citations,
			}));
		},
	});
	const latestMessageId = messages[messages.length - 1]?.id;

	useEffect(() => {
		if (isLauncherHidden) {
			setIsOpen(false);
		}
	}, [isLauncherHidden]);

	useEffect(() => {
		if (!isOpen) {
			return;
		}

		textareaRef.current?.focus();
	}, [isOpen]);

	useEffect(() => {
		if (!scrollRef.current) {
			return;
		}
		if (!latestMessageId && !isLoading) {
			return;
		}

		scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
	}, [isLoading, latestMessageId]);

	const submitDraft = async (event?: FormEvent) => {
		event?.preventDefault();
		const trimmed = draft.trim();
		if (!trimmed || isLoading) {
			return;
		}

		setDraft("");
		await sendMessage(trimmed);
	};

	const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== "Enter" || event.shiftKey) {
			return;
		}

		event.preventDefault();
		void submitDraft();
	};

	const resetConversation = () => {
		setMessages([]);
		setCitationsByMessageId({});
		setDraft("");
	};

	return (
		<>
			{!isLauncherHidden && !isOpen ? (
				<Button
					variant="outline"
					onClick={() => setIsOpen(true)}
					className="fixed right-4 bottom-4 z-40 h-10 px-4 shadow-float sm:right-6 sm:bottom-6"
				>
					<MessageSquare />
					Ask the collection
				</Button>
			) : null}

			{isOpen ? (
				<section
					aria-label="Ask the collection"
					className="fixed inset-x-3 bottom-3 z-40 flex h-[72dvh] flex-col rounded-lg border bg-background shadow-float sm:inset-x-auto sm:right-6 sm:bottom-6 sm:h-[min(720px,calc(100dvh-7rem))] sm:w-107.5"
				>
					<div className="flex items-center gap-2 border-b py-3 pr-3 pl-4">
						<div className="mr-auto min-w-0">
							<h2 className="font-semibold">Ask the collection</h2>
							<p className="truncate text-sm text-muted-foreground">
								{organizationName}
							</p>
						</div>
						<Button variant="ghost" onClick={resetConversation}>
							<RefreshCcw />
							New chat
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close chat"
							onClick={() => setIsOpen(false)}
						>
							<X />
						</Button>
					</div>

					<div
						ref={scrollRef}
						className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
					>
						{messages.length === 0 ? (
							<div className="space-y-2">
								<p className="text-secondary-foreground">
									Answers come from the descriptions and the text read in this
									organization's pictures.
								</p>
								{starterPrompts.map((prompt) => (
									<button
										key={prompt}
										type="button"
										onClick={() => {
											setDraft(prompt);
											queueMicrotask(() => {
												textareaRef.current?.focus();
											});
										}}
										className="block w-full rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-muted"
									>
										{prompt}
									</button>
								))}
							</div>
						) : null}

						{messages.map((message) => {
							const text = messageText(message.parts);
							const citations = citationsByMessageId[message.id] ?? [];
							const isAssistant = message.role === "assistant";

							return (
								<div key={message.id} className="space-y-3">
									<p
										className={cn(
											"wrap-anywhere whitespace-pre-wrap",
											!isAssistant &&
												"ml-auto w-fit max-w-[92%] rounded-lg bg-muted px-3 py-2",
										)}
									>
										{text}
									</p>
									{isAssistant && citations.length > 0 ? (
										<div className="space-y-3">
											<p className="text-sm font-semibold">Sources</p>
											{citations.map((citation) => (
												<CitationCard
													key={citation.documentId}
													citation={citation}
												/>
											))}
										</div>
									) : null}
								</div>
							);
						})}

						{isLoading ? (
							<p
								role="status"
								className="flex items-center gap-2 text-sm text-muted-foreground"
							>
								<Loader2 className="animate-spin" />
								Searching the pictures...
							</p>
						) : null}
					</div>

					<form className="space-y-2 border-t p-4" onSubmit={submitDraft}>
						{error ? <Notice tone="error">{error.message}</Notice> : null}
						<Textarea
							ref={textareaRef}
							aria-label="Your question"
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={handleComposerKeyDown}
							rows={3}
							placeholder="Ask about the pictures"
							className="resize-none"
						/>
						<div className="flex items-center justify-between gap-3">
							<p className="text-sm text-muted-foreground">
								Shift+Enter for a new line
							</p>
							<Button type="submit" disabled={!draft.trim() || isLoading}>
								{isLoading ? (
									<Loader2 className="animate-spin" />
								) : (
									<SendHorizonal />
								)}
								{isLoading ? "Thinking" : "Send"}
							</Button>
						</div>
					</form>
				</section>
			) : null}
		</>
	);
}
