import type { ReactNode } from "react";
import marketStall from "@/assets/market-stall.webp";

// Placed by hand, in percent of the picture: left, top, width, height.
const signs = [
	{ text: "8 for 10,00", box: [2.6, 2.8, 9.7, 11.6] },
	{ text: "8 for 10,00", box: [23.3, 3.1, 9.2, 11.7] },
	{ text: "10,00 a box", box: [34.1, 3.5, 8.6, 11.8] },
	{ text: "5 for 10,00", box: [70.9, 4.6, 8.4, 11] },
] as const;

/**
 * The screens before the first project: a short form, and beside it a picture with
 * its findings, because that is what the product does.
 */
export function EntryPage({
	title,
	intro,
	children,
}: {
	title: string;
	intro: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div className="grid items-center gap-x-6 gap-y-12 pt-7 lg:min-h-[calc(100dvh-240px)] lg:grid-cols-3 lg:pt-0">
			<div className="w-full max-w-sm space-y-6 lg:max-w-none lg:pr-10 xl:pr-16">
				<div className="space-y-2">
					<h1 className="text-xl font-semibold">{title}</h1>
					<div className="wrap-anywhere text-secondary-foreground">{intro}</div>
				</div>
				{children}
			</div>
			<div className="@container relative overflow-hidden rounded-lg bg-muted lg:col-span-2">
				<img
					src={marketStall}
					alt="A fruit stall with an outline around each of its four price signs"
					width={1440}
					height={823}
					className="block h-auto w-full"
				/>
				<div aria-hidden="true">
					{signs.map(({ text, box: [left, top, width, height] }) => (
						<div key={left}>
							<div
								className="finding-outline absolute"
								style={{
									left: `${left}%`,
									top: `${top}%`,
									width: `${width}%`,
									height: `${height}%`,
								}}
							/>
							{/* Below this width two neighbors would touch. */}
							<span
								className="absolute mt-1.5 hidden h-5 items-center rounded-sm border bg-background px-1.5 text-xs font-medium whitespace-nowrap tabular-nums @3xl:flex"
								style={{ left: `${left}%`, top: `${top + height}%` }}
							>
								{text}
							</span>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
