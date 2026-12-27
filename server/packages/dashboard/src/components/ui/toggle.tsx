import { Toggle as TogglePrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

export function Toggle({
	className,
	...props
}: React.ComponentProps<typeof TogglePrimitive.Root>) {
	return (
		<TogglePrimitive.Root
			className={cn(
				"inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-muted data-[state=on]:font-medium data-[state=on]:text-foreground",
				className,
			)}
			{...props}
		/>
	);
}
