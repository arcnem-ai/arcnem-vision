import type * as React from "react";

import { cn } from "@/lib/utils";

// 16 px on a phone, because iOS zooms into a field with smaller text.
const fieldClassName =
	"w-full min-w-0 rounded-md border bg-background px-2.5 text-lg text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
	return <input className={cn(fieldClassName, "h-8", className)} {...props} />;
}

export function Textarea({
	className,
	...props
}: React.ComponentProps<"textarea">) {
	return (
		<textarea
			className={cn(fieldClassName, "block py-1.5", className)}
			{...props}
		/>
	);
}
