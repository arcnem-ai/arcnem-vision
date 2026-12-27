import type * as React from "react";

import { cn } from "@/lib/utils";

/** One item of a list that needs its own edges. Sections use a hairline. */
export function Card({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("min-w-0 rounded-lg border bg-background p-4", className)}
			{...props}
		/>
	);
}
