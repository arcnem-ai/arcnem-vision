import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// The control on the page that was used last. A dialog gives the focus back to
// it. The focus at the moment of opening is not enough: a button that is
// disabled during its work has lost it, Safari does not focus a clicked button,
// and one dialog can open the next.
let lastControl: HTMLElement | null = null;

function rememberControl({ target }: Event) {
	if (!(target instanceof Element) || isDialogOpen()) return;
	lastControl =
		target.closest<HTMLElement>("a, button, input, select, textarea") ??
		lastControl;
}

function isDialogOpen() {
	return document.querySelector('[role="dialog"]') !== null;
}

if (typeof document !== "undefined") {
	document.addEventListener("focusin", rememberControl);
	document.addEventListener("pointerdown", rememberControl, true);
}

/**
 * The one dialog. The page keeps `open`; the dialog asks to close with
 * `onClose`. With `busy` it stays until the work is done, and with `keepOpen`
 * only its own buttons close it, so a stray click or Escape loses nothing.
 */
export function Dialog({
	open,
	onClose,
	title,
	titleExtra,
	description,
	busy = false,
	keepOpen = false,
	closeLabel = "Close",
	className,
	children,
}: {
	open: boolean;
	onClose: () => void;
	title: ReactNode;
	/** Facts beside the title, such as a version. */
	titleExtra?: ReactNode;
	description?: ReactNode;
	busy?: boolean;
	keepOpen?: boolean;
	closeLabel?: string;
	className?: string;
	children: ReactNode;
}) {
	const stays = busy || keepOpen;
	return (
		<DialogPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0" />
				<DialogPrimitive.Content
					{...(description ? {} : { "aria-describedby": undefined })}
					onEscapeKeyDown={(event) => {
						if (stays) event.preventDefault();
					}}
					onInteractOutside={(event) => {
						const target = event.target;
						const onToast =
							target instanceof Element &&
							target.closest("[data-sonner-toaster]") !== null;
						if (stays || onToast) event.preventDefault();
					}}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						if (!isDialogOpen()) lastControl?.focus();
					}}
					className={cn(
						"fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-24px)] w-[calc(100vw-24px)] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background shadow-float outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0",
						className,
					)}
				>
					<div className="flex shrink-0 items-start gap-4 border-b py-3 pr-3 pl-4 sm:pl-6">
						<div className="min-w-0 flex-1 py-1">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
								<DialogPrimitive.Title className="text-lg font-semibold wrap-anywhere">
									{title}
								</DialogPrimitive.Title>
								{titleExtra}
							</div>
							{description ? (
								<DialogPrimitive.Description className="mt-1 text-sm text-secondary-foreground">
									{description}
								</DialogPrimitive.Description>
							) : null}
						</div>
						<DialogPrimitive.Close asChild>
							<Button
								variant="ghost"
								size="icon"
								aria-label={closeLabel}
								disabled={busy}
							>
								<X />
							</Button>
						</DialogPrimitive.Close>
					</div>
					{children}
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

export function DialogBody({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className={cn("min-h-0 flex-1 overflow-y-auto p-4 sm:p-6", className)}>
			{children}
		</div>
	);
}

export function DialogFooter({ children }: { children: ReactNode }) {
	return (
		<div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-6">
			{children}
		</div>
	);
}
