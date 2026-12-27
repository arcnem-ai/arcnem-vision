import { CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const icons = { success: CircleCheck, error: TriangleAlert, info: Info };

/** What an action did, next to where it was done. */
export function Notice({
	tone,
	children,
	className,
}: {
	tone: keyof typeof icons;
	children: ReactNode;
	className?: string;
}) {
	const Icon = icons[tone];
	return (
		<div
			role={tone === "error" ? "alert" : "status"}
			className={cn(
				"flex items-start gap-2 rounded-md border bg-background px-3 py-1.5 text-sm",
				className,
			)}
		>
			<Icon aria-hidden="true" className="mt-0.5" />
			<div className="min-w-0 wrap-anywhere">{children}</div>
		</div>
	);
}
