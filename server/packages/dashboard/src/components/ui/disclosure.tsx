import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** What few people need, one press away. */
export function Disclosure({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<details className="group/disclosure">
			<summary className="flex min-h-7 w-fit list-none items-center gap-1.5 rounded-sm text-sm text-secondary-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
				<ChevronRight
					aria-hidden="true"
					className="transition-transform group-open/disclosure:rotate-90"
				/>
				{title}
			</summary>
			<div className="mt-2 space-y-4">{children}</div>
		</details>
	);
}
