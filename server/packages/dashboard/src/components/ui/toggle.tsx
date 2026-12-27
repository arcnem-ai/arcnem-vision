import { Toggle as TogglePrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

export function Toggle({
	className,
	variant = "outline",
	...props
}: React.ComponentProps<typeof TogglePrimitive.Root> & {
	/** Quiet has no line, for a choice beside a picture. */
	variant?: "outline" | "quiet";
}) {
	return (
		<TogglePrimitive.Root
			className={cn(
				"inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-muted data-[state=on]:font-medium data-[state=on]:text-foreground",
				variant === "outline" ? "border" : "min-h-7 px-2.5",
				className,
			)}
			{...props}
		/>
	);
}
