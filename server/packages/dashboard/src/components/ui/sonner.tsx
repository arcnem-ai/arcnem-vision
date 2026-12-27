import { CircleCheck, TriangleAlert } from "lucide-react";
import type { CSSProperties } from "react";
import { Toaster as Sonner } from "sonner";

export function Toaster() {
	return (
		<Sonner
			closeButton
			position="bottom-right"
			icons={{ success: <CircleCheck />, error: <TriangleAlert /> }}
			// A modal dialog takes the pointer from the page, but not from a toast.
			className="pointer-events-auto"
			style={
				{
					"--normal-bg": "var(--background)",
					"--normal-border": "var(--border)",
					"--normal-text": "var(--foreground)",
					"--border-radius": "var(--radius-lg)",
					fontFamily: "inherit",
				} as CSSProperties
			}
		/>
	);
}
