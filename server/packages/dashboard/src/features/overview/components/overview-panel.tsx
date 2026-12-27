import { Link, useHydrated } from "@tanstack/react-router";
import { ArrowUp, RotateCw } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { toast } from "sonner";
import { PageHead, PartHead } from "@/components/page-head";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { FailedNotice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import type { DashboardData } from "@/features/dashboard/types";
import { useAddPictures } from "@/features/documents/components/add-pictures";
import { Thumbnail } from "@/features/documents/components/picture-image";
import {
	PictureGrid,
	PictureGridLoading,
	PictureTile,
} from "@/features/documents/components/picture-tile";
import { rememberOpened } from "@/features/documents/opened-picture";
import { FailingNotice } from "@/features/overview/components/failing-notice";
import { lineKey } from "@/features/overview/overview-lines";
import type { ResultLine } from "@/features/overview/types";
import { FIRST_NEEDS, useOverview } from "@/features/overview/use-overview";
import { RunAnswer, RunState } from "@/features/runs/components/run-result";
import { useReviewRun } from "@/features/runs/use-review-run";
import { useRunAgain } from "@/features/runs/use-run-again";
import { exactTime, today } from "@/lib/time";
import { plural } from "@/lib/utils";

const quietLink =
	"rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground";

function nameOf(line: ResultLine) {
	const name =
		line.document?.name ?? (line.document ? "Picture" : "No picture");
	return line.documentCount > 1
		? `${name} and ${line.documentCount - 1} more`
		: name;
}

function LineAction({
	line,
	onRunAgain,
	onLooksRight,
}: {
	line: ResultLine;
	onRunAgain: (button: HTMLElement) => void;
	onLooksRight: (button: HTMLElement) => void;
}) {
	const className = buttonVariants({ variant: "outline" });
	const { document, reason, runCount, state, workflowId } = line;
	if (state === "needs_review") {
		return (
			<span className="flex shrink-0 gap-2">
				{document ? (
					<Link
						to="/pictures/$pictureId"
						params={{ pictureId: document.id }}
						search={(previous) => ({ showArchived: previous.showArchived })}
						className={className}
						onClick={(event) =>
							rememberOpened(
								event,
								document.id,
								event.currentTarget.closest("li"),
							)
						}
					>
						Review
					</Link>
				) : (
					<Link to="/runs" className={className}>
						See runs
					</Link>
				)}
				<Button
					variant="outline"
					onClick={(event) => onLooksRight(event.currentTarget)}
				>
					Looks right
				</Button>
			</span>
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
	onLooksRight,
}: {
	line: ResultLine;
	isQueued: boolean;
	onImageError: () => void;
	onRunAgain: () => void;
	/** Gets the row, which goes away. */
	onLooksRight: (row: Element | null) => void;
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
				<Thumbnail
					url={line.document?.thumbnailUrl ?? null}
					onError={onImageError}
				/>
				<RunState
					state={line.state}
					review={line.review}
					isQueued={isQueued}
					className="gap-2 text-base"
				/>
			</div>
			<div className="order-last col-span-full min-w-0 lg:order-none lg:col-span-1 xl:col-span-2">
				<p className="truncate" title={title}>
					{title}
				</p>
				<p className="text-sm leading-4.5 text-muted-foreground lg:mt-1.5 lg:truncate">
					{line.state === "done" ? (
						<RunAnswer {...line} />
					) : line.state === "running" || isQueued ? null : (
						why
					)}
					{line.state === "running" || isQueued || (!why && !line.answer)
						? null
						: " · "}
					{line.workflowName}
				</p>
			</div>
			{/* On a phone the buttons are the last line, where two have room. */}
			<div className="contents text-sm text-muted-foreground tabular-nums sm:flex sm:min-h-8 sm:items-center sm:justify-between sm:gap-4">
				<time dateTime={line.startedAt}>{exactTime(line.startedAt)}</time>
				{isQueued ? null : (
					<div className="order-last col-span-full empty:hidden sm:order-none">
						<LineAction
							line={line}
							onRunAgain={(button) => {
								// The button goes away. The focus stays in its row.
								button.closest("li")?.focus({ preventScroll: true });
								onRunAgain();
							}}
							onLooksRight={(button) => onLooksRight(button.closest("li"))}
						/>
					</div>
				)}
			</div>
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
		<>
			<OverviewHead />
			<Skeleton className="mb-3 h-5 w-24" />
			<PictureGridLoading />
		</>
	);
}

/** Two questions: what needs you, and what was read. */
export function OverviewPanel({
	organizationId,
	projects,
	workflows,
	workflowTemplates,
	canRunFailedAgain,
}: {
	organizationId: string;
	/** An owner or admin of the organization. */
	canRunFailedAgain: boolean;
} & Pick<DashboardData, "projects" | "workflows" | "workflowTemplates">) {
	const {
		overview,
		newCount,
		isStale,
		refresh,
		showNew,
		showAllNeeds,
		expectPictures,
		showReview,
	} = useOverview(organizationId);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const { addButton, addDialog, firstPicture } = useAddPictures({
		projects,
		workflows,
		workflowTemplates,
		onAdded: (documentIds, areRead) => {
			if (areRead) expectPictures(documentIds);
		},
	});
	const { askedRunIds, runAgain } = useRunAgain();
	const review = useReviewRun();

	const takeBack = async (runId: string) => {
		if (await review(runId, null)) await showReview(runId, false);
	};
	const finishReview = async (runId: string, row: Element | null) => {
		if (!(await review(runId, { verdict: "right" }))) return;
		// The row goes away. The focus moves to the one beside it.
		const next =
			row?.nextElementSibling ??
			row?.previousElementSibling ??
			contentRef.current;
		(next as HTMLElement | null)?.focus({ preventScroll: true });
		toast.success("Looks right", {
			id: runId,
			action: { label: "Undo", onClick: () => void takeBack(runId) },
		});
		await showReview(runId, true);
	};

	if (!overview) {
		return isStale ? (
			<>
				<OverviewHead />
				<FailedNotice onTryAgain={refresh}>
					The overview could not be loaded.
				</FailedNotice>
			</>
		) : (
			<OverviewLoading />
		);
	}
	const { needsPerson, read, isReadToday, hasPictures } = overview;

	return (
		<div ref={contentRef} tabIndex={-1} className="outline-none">
			<OverviewHead>{hasPictures ? addButton : null}</OverviewHead>

			<FailingNotice
				workflows={overview.failing}
				canRunAgain={canRunFailedAgain}
			/>

			{needsPerson.results.length > 0 ? (
				<section className="mb-8">
					<PartHead title="Needs you" count={needsPerson.count} />
					<ul className="border-t">
						{needsPerson.results.map((line) => (
							<NeedsRow
								key={lineKey(line)}
								line={line}
								isQueued={askedRunIds.has(line.runId)}
								onImageError={refresh}
								onLooksRight={(row) => void finishReview(line.runId, row)}
								onRunAgain={() => {
									if (!line.document) return;
									void runAgain({
										runId: line.runId,
										workflowId: line.workflowId,
										documentId: line.document.id,
									});
								}}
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
					<PictureGrid>
						{read.results.map((line) =>
							line.document ? (
								<PictureTile
									key={lineKey(line)}
									picture={line.document}
									name={nameOf(line)}
									result={line}
									time={line.startedAt}
									onImageError={refresh}
								/>
							) : null,
						)}
					</PictureGrid>
				</section>
			) : hasPictures ? (
				needsPerson.results.length > 0 ? null : (
					<Empty title="Nothing read yet">
						{workflows.length > 0 ? (
							<>
								Open a picture under{" "}
								<Link to="/pictures" className="rounded-sm underline">
									Pictures
								</Link>{" "}
								and run a workflow on it.
							</>
						) : (
							<>
								Create a workflow under{" "}
								<Link to="/workflows" className="rounded-sm underline">
									Workflows
								</Link>
								, then run it on a picture.
							</>
						)}
					</Empty>
				)
			) : (
				firstPicture
			)}

			<div
				role="status"
				className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center"
			>
				{newCount > 0 || isStale ? (
					<Button
						variant="outline"
						className="pointer-events-auto raised"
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

			{addDialog}
		</div>
	);
}
