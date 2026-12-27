import type { ReactNode } from "react";

/** A whole page that has only one thing to say, and the way on. */
export function MessagePage({
	title,
	children,
	action,
}: {
	title: string;
	children: ReactNode;
	action: ReactNode;
}) {
	return (
		<div className="mx-auto max-w-sm pt-12 sm:pt-24">
			<h1 className="text-xl font-semibold">{title}</h1>
			<div className="mt-2 wrap-anywhere text-secondary-foreground">
				{children}
			</div>
			<div className="mt-6 flex flex-wrap gap-2">{action}</div>
		</div>
	);
}
