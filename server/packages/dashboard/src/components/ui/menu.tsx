import { Check } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;
export const MenuRadioGroup = DropdownMenu.RadioGroup;

const itemClassName =
	"relative flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 text-sm -outline-offset-2 select-none data-disabled:opacity-50 data-highlighted:bg-muted";

export function MenuContent({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenu.Content>) {
	return (
		<DropdownMenu.Portal>
			<DropdownMenu.Content
				align="end"
				sideOffset={8}
				className={cn(
					"z-50 max-h-(--radix-dropdown-menu-content-available-height) w-64 overflow-y-auto rounded-lg border bg-background p-1 shadow-float outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0",
					className,
				)}
				{...props}
			/>
		</DropdownMenu.Portal>
	);
}

export function MenuItem({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenu.Item>) {
	return (
		<DropdownMenu.Item className={cn(itemClassName, className)} {...props} />
	);
}

export function MenuRadioItem({
	className,
	children,
	...props
}: React.ComponentProps<typeof DropdownMenu.RadioItem>) {
	return (
		<DropdownMenu.RadioItem
			className={cn(itemClassName, "pr-8", className)}
			{...props}
		>
			<span className="truncate">{children}</span>
			<DropdownMenu.ItemIndicator className="absolute right-2">
				<Check />
			</DropdownMenu.ItemIndicator>
		</DropdownMenu.RadioItem>
	);
}

export function MenuLabel({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenu.Label>) {
	return (
		<DropdownMenu.Label
			className={cn("px-2 py-1.5 text-sm text-muted-foreground", className)}
			{...props}
		/>
	);
}

export function MenuSeparator() {
	return <DropdownMenu.Separator className="-mx-1 my-1 h-px bg-border" />;
}
