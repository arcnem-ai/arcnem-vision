import { Link, useHydrated } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUp, ImageIcon, Plus, RotateCw } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHead, PartHead } from "@/components/page-head";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import type { DashboardData } from "@/features/dashboard/types";
import {
	PictureImage,
	pictureGridClassName,
} from "@/features/documents/components/picture-image";
import { runDocumentWorkflow } from "@/features/documents/server/document-mutations";
import { PICTURE_TYPES } from "@/features/documents/use-upload-picture";
import { AddPicturesDialog } from "@/features/overview/components/add-pictures-dialog";
import { lineKey } from "@/features/overview/overview-lines";
import type { ResultLine } from "@/features/overview/types";
import { FIRST_NEEDS, useOverview } from "@/features/overview/use-overview";
import { exactTime, shortTime, today } from "@/lib/time";
import { errorMessage, plural } from "@/lib/utils";

const quietLink =
	"rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground";

function nameOf(line: ResultLine) {
	const name =
		line.document?.name ?? (line.document ? "Picture" : "No picture");
	return line.documentCount > 1
		? `${name} and ${line.documentCount - 1} more`
		: name;
}

const stateWords = {
	failed: { kind: "failed", word: "Failed" },
	needs_review: { kind: "review", word: "Needs review" },
	running: { kind: "running", word: "Reading" },
	done: { kind: "done", word: "Done" },
} as const;

function LineState({
	line,
	isQueued,
}: {
	line: ResultLine;
	isQueued?: boolean;
}) {
	const { kind, word } = stateWords[line.state];
	return (
		// At the top of its line, or the line is taller than one with an answer.
		<Status
			kind={isQueued ? "waiting" : kind}
			className="gap-2 align-top text-base"
		>
			{isQueued ? "Queued" : word}
		</Status>
	);
}

function LineAction({
	line,
	onRunAgain,
}: {
	line: ResultLine;
	onRunAgain: (button: HTMLElement) => void;
}) {
	const className = buttonVariants({ variant: "outline" });
	const { document, reason, runCount, state, workflowId } = line;
	if (state === "needs_review") {
		return document ? (
			<Link
				to="/pictures/$pictureId"
				params={{ pictureId: document.id }}
				search={(previous) => ({ showArchived: previous.showArchived })}
				className={className}
			>
				Review
			</Link>
		) : (
			<Link to="/runs" className={className}>
				See runs
			</Link>
		);
	}
	if (state !== "failed") return null;
	// "Run again" reads one picture. Other runs need more than that to repeat.
	if (runCount === 1 && document && line.documentCount === 1) {
		return (
			<Button
				variant="outline"
				onClick={(event) => onRunAgain(event.currentTarget)}
			>
				Run again
			</Button>
		);
	}
	return (
		<Link
			to="/runs"
			search={(previous) => ({
				showArchived: previous.showArchived,
				workflow: workflowId,
				failure: reason ?? undefined,
			})}
			className={className}
		>
			{runCount > 1 ? "See runs" : "See run"}
		</Link>
	);
}

function NeedsRow({
	line,
	isQueued,
	onImageError,
	onRunAgain,
}: {
	line: ResultLine;
	isQueued: boolean;
	onImageError: () => void;
	onRunAgain: () => void;
}) {
	const title =
		line.runCount > 1
			? `${plural(line.runCount, line.document ? "picture" : "run")} failed`
			: nameOf(line);
	const why = line.reason ?? line.question;
	return (
		<li
			tabIndex={-1}
			className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 border-b py-2.5 lg:min-h-14.5 lg:grid-cols-3 lg:py-1.5 xl:grid-cols-4"
		>
			<div className="flex min-w-0 items-center gap-4">
				<div className="h-9 w-13.5 shrink-0 overflow-hidden rounded-sm bg-muted">
					{line.document ? (
						<Thumbnail
							url={line.document.thumbnailUrl}
							onError={onImageError}
						/>
					) : (
						<NoThumbnail />
					)}
				</div>
				<LineState line={line} isQueued={isQueued} />
			</div>
			<div className="order-last col-span-full min-w-0 lg:order-none lg:col-span-1 xl:col-span-2">
				<p className="truncate" title={title}>
					{title}
				</p>
				<p className="text-sm leading-4.5 text-muted-foreground lg:mt-1.5 lg:truncate">
					{line.state === "done" ? (
						<Answer line={line} />
					) : line.state === "running" || isQueued ? null : (
						why
					)}
					{line.state === "running" || isQueued || (!why && !line.answer)
						? null
						: " · "}
					{line.workflowName}
				</p>
			</div>
			<div className="flex min-h-8 items-center justify-between gap-4 text-sm text-muted-foreground tabular-nums">
				<time dateTime={line.startedAt}>{exactTime(line.startedAt)}</time>
				{isQueued ? null : (
					<LineAction
						line={line}
						onRunAgain={(button) => {
							// The button goes away. The focus stays in its row.
							button.closest("li")?.focus({ preventScroll: true });
							onRunAgain();
						}}
					/>
				)}
			</div>
		</li>
	);
}

function NoThumbnail() {
	return (
		<div className="grid h-full place-items-center text-muted-foreground">
			<ImageIcon aria-hidden="true" />
		</div>
	);
}

function Thumbnail({ url, onError }: { url: string; onError: () => void }) {
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	if (failedUrl === url) return <NoThumbnail />;
	return (
		<img
			src={url}
			// The name is beside it.
			alt=""
			className="h-full w-full object-cover"
			onError={() => {
				setFailedUrl(url);
				onError();
			}}
		/>
	);
}

function Answer({ line }: { line: ResultLine }) {
	return line.answer ? (
		<>
			<span className="font-semibold text-foreground tabular-nums">
				{line.answer}
			</span>
			{line.question ? (
				<span className="ml-2 text-secondary-foreground">{line.question}</span>
			) : null}
		</>
	) : null;
}

function PictureTile({
	line,
	onImageError,
}: {
	line: ResultLine;
	onImageError: () => void;
}) {
	const { document } = line;
	if (!document) return null;
	const name = nameOf(line);
	return (
		<li className="min-w-0">
			<Link
				to="/pictures/$pictureId"
				params={{ pictureId: document.id }}
				search={(previous) => ({ showArchived: previous.showArchived })}
				className="block rounded-lg"
			>
				<div className="aspect-322/190 overflow-hidden rounded-lg bg-muted">
					<PictureImage
						url={document.thumbnailUrl}
						alt={document.description ?? name}
						onError={onImageError}
					/>
				</div>
				<p
					className="mt-2.5 truncate"
					title={[line.answer, line.question].filter(Boolean).join(" · ")}
				>
					{line.state === "done" && line.answer ? (
						<Answer line={line} />
					) : (
						<LineState line={line} />
					)}
				</p>
				<p className="mt-px flex justify-between gap-3 text-sm leading-4.5 text-muted-foreground">
					<span className="truncate">{name}</span>
					<time dateTime={line.startedAt} className="shrink-0 tabular-nums">
						{shortTime(line.startedAt)}
					</time>
				</p>
			</Link>
		</li>
	);
}

function OverviewHead({ children }: { children?: ReactNode }) {
	// The server does not know the date of the reader.
	const isHydrated = useHydrated();
	return (
		<PageHead title="Overview" note={isHydrated ? today() : null}>
			{children}
		</PageHead>
	);
}

function OverviewLoading() {
	return (
		<div aria-busy="true">
			<OverviewHead />
			<span className="sr-only" role="status">
				Loading
			</span>
			<Skeleton className="mb-3 h-5 w-24" />
			<div className={pictureGridClassName}>
				{["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => (
					<div key={key}>
						<Skeleton className="aspect-322/190 w-full rounded-lg" />
						<Skeleton className="mt-3 h-4 w-1/2" />
						<Skeleton className="mt-2 h-3.5 w-full" />
					</div>
				))}
			</div>
		</div>
	);
}

function OverviewFailed({ onTryAgain }: { onTryAgain: () => Promise<void> }) {
	const [isTrying, setIsTrying] = useState(false);
	return (
		<>
			<OverviewHead />
			<Notice tone="error">
				The overview could not be loaded.{" "}
				<button
					type="button"
					className="rounded-sm font-medium underline underline-offset-4"
					disabled={isTrying}
					onClick={() => {
						setIsTrying(true);
						void onTryAgain().finally(() => setIsTrying(false));
					}}
				>
					{isTrying ? "Trying..." : "Try again"}
				</button>
			</Notice>
		</>
	);
}

/** Two questions: what needs you, and what was read. */
export function OverviewPanel({
	organizationId,
	projects,
	workflows,
}: {
	organizationId: string;
	projects: DashboardData["projects"];
	workflows: DashboardData["workflows"];
}) {
	const {
		overview,
		newCount,
		isStale,
		refresh,
		showNew,
		showAllNeeds,
		expectPictures,
	} = useOverview(organizationId);
	const startWorkflow = useServerFn(runDocumentWorkflow);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const [files, setFiles] = useState<File[]>([]);
	// The failed run that each row asked to repeat, until a newer one is there.
	const [queued, setQueued] = useState<ReadonlySet<string>>(new Set());

	if (!overview) {
		return isStale ? (
			<OverviewFailed onTryAgain={refresh} />
		) : (
			<OverviewLoading />
		);
	}
	const { needsPerson, read, isReadToday, hasPictures } = overview;
	const openProjects = projects.filter((project) => !project.archivedAt);
	const openWorkflows = workflows.filter((workflow) => !workflow.archivedAt);

	const runAgain = async (line: ResultLine) => {
		if (!line.document) return;
		setQueued((current) => new Set(current).add(line.runId));
		try {
			await startWorkflow({
				data: { documentId: line.document.id, workflowId: line.workflowId },
			});
		} catch (error) {
			setQueued((current) => {
				const next = new Set(current);
				next.delete(line.runId);
				return next;
			});
			toast.error(errorMessage(error, "The workflow could not start."));
		}
	};

	const addButton = (
		<Button
			title="JPG, PNG or WebP, up to 10 MB each"
			disabled={openProjects.length === 0}
			onClick={() => fileInputRef.current?.click()}
		>
			<Plus />
			Add pictures
		</Button>
	);

	return (
		<div ref={contentRef} tabIndex={-1} className="outline-none">
			<OverviewHead>{hasPictures ? addButton : null}</OverviewHead>
			<input
				ref={fileInputRef}
				type="file"
				multiple
				accept={PICTURE_TYPES.join(",")}
				aria-label="Pictures to add"
				className="hidden"
				onChange={(event) => {
					setFiles([...(event.target.files ?? [])]);
					event.target.value = "";
				}}
			/>

			{needsPerson.results.length > 0 ? (
				<section className="mb-8">
					<PartHead title="Needs you" count={needsPerson.count} />
					<ul className="border-t">
						{needsPerson.results.map((line) => (
							<NeedsRow
								key={lineKey(line)}
								line={line}
								isQueued={queued.has(line.runId)}
								onImageError={refresh}
								onRunAgain={() => void runAgain(line)}
							/>
						))}
					</ul>
					{needsPerson.nextCursor ? (
						<p className="mt-3">
							{needsPerson.results.length <= FIRST_NEEDS ? (
								<button
									type="button"
									className={quietLink}
									onClick={() => void showAllNeeds()}
								>
									All that need you
								</button>
							) : (
								<span className="text-sm text-muted-foreground">
									The latest {needsPerson.results.length} of {needsPerson.count}
									. The others are under{" "}
									<Link to="/runs" className="rounded-sm underline">
										Runs
									</Link>
									.
								</span>
							)}
						</p>
					) : null}
				</section>
			) : null}

			{read.results.length > 0 ? (
				<section>
					<PartHead
						title={isReadToday ? "Read today" : "Read last"}
						count={isReadToday ? read.count : undefined}
					>
						<Link to="/pictures" className={quietLink}>
							All pictures
						</Link>
					</PartHead>
					<ul className={pictureGridClassName}>
						{read.results.map((line) => (
							<PictureTile
								key={lineKey(line)}
								line={line}
								onImageError={refresh}
							/>
						))}
					</ul>
				</section>
			) : hasPictures ? (
				needsPerson.results.length > 0 ? null : (
					<Empty title="Nothing read yet">
						Open a picture under{" "}
						<Link to="/pictures" className="rounded-sm underline">
							Pictures
						</Link>{" "}
						and run a workflow on it.
					</Empty>
				)
			) : (
				<div className="grid aspect-322/190 w-full place-items-center rounded-lg border sm:max-w-80.5">
					{openProjects.length > 0 ? (
						addButton
					) : (
						<p className="p-4 text-center text-sm text-muted-foreground">
							Create a project under{" "}
							<Link to="/keys" className="rounded-sm underline">
								Keys
							</Link>{" "}
							first.
						</p>
					)}
				</div>
			)}

			<div
				role="status"
				className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center"
			>
				{newCount > 0 || isStale ? (
					<Button
						variant="outline"
						className="pointer-events-auto shadow-float"
						onClick={() => {
							contentRef.current?.focus({ preventScroll: true });
							if (newCount === 0) return void refresh();
							showNew();
							window.scrollTo({ top: 0 });
						}}
					>
						{newCount > 0 ? <ArrowUp /> : <RotateCw />}
						{newCount > 0
							? `Show ${newCount} new`
							: "Could not update. Try again"}
					</Button>
				) : null}
			</div>

			{files.length > 0 ? (
				<AddPicturesDialog
					files={files}
					projects={openProjects}
					workflows={openWorkflows}
					onAdded={expectPictures}
					onClose={() => setFiles([])}
				/>
			) : null}
		</div>
	);
}
