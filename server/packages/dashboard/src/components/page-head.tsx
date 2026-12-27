import type { ReactNode } from "react";

/** The title of a section, with its actions on the right. */
export function PageHead({
	title,
	note,
	children,
}: {
	title: string;
	/** A quiet fact beside the title, such as the date. */
	note?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div className="mb-6 flex min-h-10 flex-wrap items-center gap-2">
			<div className="mr-auto flex flex-1 basis-40 flex-wrap items-baseline gap-x-4 pr-4">
				<h1 className="text-xl font-semibold">{title}</h1>
				{note ? <p className="text-muted-foreground">{note}</p> : null}
			</div>
			<div className="flex flex-wrap items-center gap-2">{children}</div>
		</div>
	);
}

/** The title of one part of a section, with how many things are in it. */
export function PartHead({
	title,
	count,
	children,
}: {
	title: string;
	count?: number;
	children?: ReactNode;
}) {
	return (
		<div className="mb-3 flex min-h-5 flex-wrap items-center gap-2 text-sm">
			<h2 className="min-w-0 font-semibold wrap-anywhere">{title}</h2>
			{count === undefined ? null : (
				<span className="text-muted-foreground tabular-nums">{count}</span>
			)}
			{children ? (
				<div className="ml-auto flex flex-wrap items-center gap-2">
					{children}
				</div>
			) : null}
		</div>
	);
}
