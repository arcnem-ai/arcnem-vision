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
					"--normal-bg": "var(--raised)",
					"--normal-border": "var(--raised-border)",
					"--normal-text": "var(--foreground)",
					// The close button has the grays of sonner, which know only light.
					"--gray2": "var(--raised-muted)",
					"--gray5": "var(--raised-border)",
					"--gray12": "var(--foreground)",
					"--border-radius": "var(--radius-lg)",
					fontFamily: "inherit",
				} as CSSProperties
			}
		/>
	);
}
