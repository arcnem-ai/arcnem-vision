import type * as React from "react";

import { cn } from "@/lib/utils";

export function Table({ className, ...props }: React.ComponentProps<"table">) {
	return (
		<div className="overflow-x-auto">
			<table
				className={cn("w-full text-left text-sm tabular-nums", className)}
				{...props}
			/>
		</div>
	);
}

export function TableHead({ className, ...props }: React.ComponentProps<"th">) {
	return (
		<th
			className={cn(
				"border-b py-1.5 pr-4 font-normal whitespace-nowrap text-muted-foreground",
				className,
			)}
			{...props}
		/>
	);
}

export function TableCell({ className, ...props }: React.ComponentProps<"td">) {
	return (
		<td
			className={cn("border-b py-1.5 pr-4 align-top", className)}
			{...props}
		/>
	);
}
