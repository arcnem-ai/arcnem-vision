import type * as React from "react";

import { cn } from "@/lib/utils";

/** A short fact about the thing beside it. For a state, use Status. */
export function Badge({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			className={cn(
				"inline-flex h-5 max-w-full shrink-0 items-center rounded-sm bg-muted px-1.5 text-xs whitespace-nowrap text-secondary-foreground tabular-nums",
				className,
			)}
			{...props}
		/>
	);
}
