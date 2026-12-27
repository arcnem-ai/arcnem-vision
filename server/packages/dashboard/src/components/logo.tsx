import { cn } from "@/lib/utils";

export function Logo({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 1024 1024"
			aria-hidden="true"
			className={cn("size-6 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="44"
			strokeLinecap="round"
		>
			<circle cx="512" cy="512" r="400" />
			<circle cx="618" cy="388" r="120" fill="var(--here)" stroke="none" />
			<path d="M228 534C300 490 392 444 512 444s212 46 284 90" />
			<path d="M228 642c72-44 164-90 284-90s212 46 284 90" />
			<path d="M228 750c72-44 164-90 284-90s212 46 284 90" />
		</svg>
	);
}
