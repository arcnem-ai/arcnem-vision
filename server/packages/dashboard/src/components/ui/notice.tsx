import { CircleCheck, Info, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";

const icons = { success: CircleCheck, error: TriangleAlert, info: Info };

/** What an action did, next to where it was done. */
export function Notice({
	id,
	tone,
	children,
	className,
}: {
	id?: string;
	tone: keyof typeof icons;
	children: ReactNode;
	className?: string;
}) {
	const Icon = icons[tone];
	return (
		<div
			id={id}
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

/** Something did not load. The person can ask for it again. */
export function FailedNotice({
	children,
	onTryAgain,
	className,
}: {
	children: ReactNode;
	onTryAgain: () => Promise<unknown>;
	className?: string;
}) {
	const [isTrying, setIsTrying] = useState(false);
	return (
		<Notice tone="error" className={className}>
			{children}{" "}
			<button
				type="button"
				className="rounded-sm font-medium underline underline-offset-4"
				disabled={isTrying}
				onClick={() => {
					setIsTrying(true);
					void onTryAgain().finally(() => setIsTrying(false));
				}}
			>
				{isTrying ? "Trying..." : "Try again"}
			</button>
		</Notice>
	);
}
