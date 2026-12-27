import type * as React from "react";

import { cn } from "@/lib/utils";

export function Label({
	className,
	htmlFor,
	...props
}: React.ComponentProps<"label"> & { htmlFor: string }) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the type asks for htmlFor
		<label
			htmlFor={htmlFor}
			className={cn(
				"mb-1 block text-sm font-medium text-secondary-foreground",
				className,
			)}
			{...props}
		/>
	);
}
