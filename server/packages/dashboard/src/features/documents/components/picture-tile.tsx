import { Link, useHydrated } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { rememberOpened } from "@/features/documents/opened-picture";
import { RunAnswer, RunState } from "@/features/runs/components/run-result";
import type { LatestResult } from "@/features/runs/types";
import { shortTime } from "@/lib/time";
import { PictureImage } from "./picture-image";

const gridClassName =
	"grid grid-cols-1 gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

export function PictureGrid({ children }: { children: ReactNode }) {
	return <ul className={gridClassName}>{children}</ul>;
}

/** A picture with what its latest run answered. */
export function PictureTile({
	picture,
	name,
	result,
	time,
	onImageError,
}: {
	picture: { id: string; description: string | null; thumbnailUrl: string };
	name: string;
	/** Null when no workflow read the picture. */
	result: LatestResult | null;
	time: string;
	onImageError: () => void;
}) {
	// The server does not know the time zone of the reader.
	const isHydrated = useHydrated();
	const { description } = picture;
	return (
		<li className="min-w-0">
			<Link
				to="/pictures/$pictureId"
				params={{ pictureId: picture.id }}
				search={(previous) => previous}
				className="block rounded-lg"
				onClick={(event) =>
					rememberOpened(event, picture.id, event.currentTarget)
				}
			>
				<div className="picture-edge aspect-322/190 overflow-hidden rounded-lg bg-muted">
					<PictureImage
						url={picture.thumbnailUrl}
						alt={description ?? name}
						onError={onImageError}
					/>
				</div>
				<p
					className="mt-2.5 truncate"
					title={
						result
							? [result.answer, result.question].filter(Boolean).join(" · ")
							: (description ?? undefined)
					}
				>
					{!result ? (
						description ? (
							<span className="text-secondary-foreground">{description}</span>
						) : (
							<span className="text-muted-foreground">Not read yet</span>
						)
					) : result.state === "done" &&
						result.answer &&
						result.review?.verdict !== "wrong" ? (
						<RunAnswer {...result} />
					) : (
						// At the top of its line, or the line is taller than one with an answer.
						<RunState
							state={result.state}
							review={result.review}
							className="gap-2 align-top text-base"
						/>
					)}
				</p>
				<p className="mt-px flex justify-between gap-3 text-sm leading-4.5 text-muted-foreground">
					<span className="truncate">{name}</span>
					<time dateTime={time} className="shrink-0 tabular-nums">
						{isHydrated ? shortTime(time) : null}
					</time>
				</p>
			</Link>
		</li>
	);
}

export function PictureGridLoading() {
	return (
		<div aria-busy="true" className={gridClassName}>
			<span className="sr-only" role="status">
				Loading
			</span>
			{["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => (
				<div key={key}>
					<Skeleton className="aspect-322/190 w-full rounded-lg" />
					<Skeleton className="mt-3 h-4 w-1/2" />
					<Skeleton className="mt-2 h-3.5 w-full" />
				</div>
			))}
		</div>
	);
}
