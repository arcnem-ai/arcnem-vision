import type { ReactNode } from "react";

/** A list with nothing in it: what is missing, and what fills it. */
export function Empty({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<div className="rounded-lg border px-4 py-8 text-center">
			<p className="font-medium">{title}</p>
			{children ? (
				<div className="mt-1 text-sm text-muted-foreground">{children}</div>
			) : null}
		</div>
	);
}
