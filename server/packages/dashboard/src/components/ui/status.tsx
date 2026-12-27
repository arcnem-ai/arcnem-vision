import {
	CircleCheck,
	CircleDashed,
	CircleSlash,
	CircleX,
	Clock,
	Loader,
	TriangleAlert,
	UserRound,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const icons = {
	done: CircleCheck,
	failed: TriangleAlert,
	review: UserRound,
	wrong: CircleX,
	running: Loader,
	waiting: Clock,
	off: CircleSlash,
	other: CircleDashed,
};

/** A state is an icon and a word in the text color, never a color alone. */
export function Status({
	kind,
	children,
	className,
}: {
	kind: keyof typeof icons;
	children: ReactNode;
	className?: string;
}) {
	const Icon = icons[kind];
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1.5 text-sm font-medium",
				className,
			)}
		>
			<Icon
				aria-hidden="true"
				className={cn(
					kind === "running" && "animate-spin [animation-duration:3s]",
				)}
			/>
			{children}
		</span>
	);
}
