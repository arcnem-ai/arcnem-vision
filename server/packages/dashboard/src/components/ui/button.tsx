import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "@/lib/utils";

/** Also for a link that looks like a button. */
export const buttonVariants = cva(
	"inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border text-sm font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50",
	{
		variants: {
			variant: {
				// The one main action of a screen. Every other button is outlined.
				default:
					"border-primary bg-primary text-primary-foreground hover:opacity-90",
				outline: "bg-background text-foreground hover:bg-muted",
				ghost:
					"border-transparent text-secondary-foreground hover:bg-muted hover:text-foreground",
			},
			size: {
				default: "h-8 px-3",
				sm: "h-7 px-2",
				icon: "size-8",
			},
		},
		defaultVariants: {
			variant: "default",
			size: "default",
		},
	},
);

export function Button({
	className,
	variant,
	size,
	type = "button",
	...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
	return (
		<button
			type={type}
			className={cn(buttonVariants({ variant, size, className }))}
			{...props}
		/>
	);
}
