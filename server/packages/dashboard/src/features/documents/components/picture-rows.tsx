import type { KeyboardEvent, PointerEvent } from "react";
import type { PictureRow } from "@/features/documents/picture-findings";
import { cn } from "@/lib/utils";

const steps: Record<string, (index: number, last: number) => number> = {
	ArrowDown: (index, last) => Math.min(index + 1, last),
	ArrowUp: (index) => Math.max(index - 1, 0),
	Home: () => 0,
	End: (_index, last) => last,
};

/**
 * A mouse that moves. When the list scrolls under a mouse at rest, the browser sends
 * a move too, and that must not take the choice from the arrow keys.
 */
export function isPointing(event: PointerEvent) {
	return (
		event.pointerType === "mouse" &&
		(event.movementX !== 0 || event.movementY !== 0)
	);
}

/**
 * The arrow keys go through all rows inside, also from one list to the next, so one
 * press of Tab leaves them.
 */
export function moveBetweenRows(
	event: KeyboardEvent<HTMLElement>,
	onMove: (rowId: string) => void,
) {
	const step = steps[event.key];
	if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
	const rows = [
		...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]"),
	];
	if (!rows.includes(event.target as HTMLElement)) return;
	// From the row that is shown, which can be the one under the pointer.
	const index = rows.findIndex((row) => row.hasAttribute("aria-current"));
	event.preventDefault();
	const row = rows[step(index, rows.length - 1)];
	if (!row?.dataset.row) return;
	row.focus();
	// The row can have the focus already, while the pointer chose another one.
	onMove(row.dataset.row);
}

export function PictureRows({
	title,
	rows,
	active,
	tabStopId,
	onPoint,
	onPick,
}: {
	title: string;
	rows: PictureRow[];
	active: PictureRow | null;
	/** The one row that Tab goes to. */
	tabStopId: string | null;
	onPoint: (row: PictureRow | null) => void;
	onPick: (row: PictureRow) => void;
}) {
	if (rows.length === 0) return null;
	return (
		<section className="border-t py-5">
			<h2 className="mb-3 text-sm font-semibold">
				{title}
				<span className="ml-2 font-normal text-muted-foreground tabular-nums">
					{rows.length}
				</span>
			</h2>
			<ul className="-mx-2" onPointerLeave={() => onPoint(null)}>
				{rows.map((row) => {
					const isActive = row.id === active?.id;
					const className =
						"flex min-h-7 w-full items-start gap-4 rounded-sm px-2 py-1 text-left text-sm";
					const content = (
						<>
							<span className="line-clamp-2 min-w-0 wrap-anywhere">
								{row.name}
							</span>
							{row.value ? (
								<span
									className={cn(
										"ml-auto shrink-0 tabular-nums",
										isActive
											? "text-foreground"
											: row.kind === "text"
												? "text-secondary-foreground"
												: "text-muted-foreground",
									)}
								>
									{row.value}
								</span>
							) : null}
						</>
					);
					return (
						<li key={row.id}>
							{row.box ? (
								<button
									type="button"
									data-row={row.id}
									aria-current={isActive || undefined}
									tabIndex={row.id === tabStopId ? 0 : -1}
									className={cn(
										className,
										"relative scroll-mt-[50dvh] -outline-offset-2 lg:scroll-mt-2",
										isActive &&
											"bg-muted font-medium before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-sm before:bg-here focus-visible:before:left-0.5",
									)}
									onPointerMove={(event) => {
										if (isPointing(event)) onPoint(row);
									}}
									onFocus={() => onPick(row)}
									onClick={() => onPick(row)}
								>
									{content}
								</button>
							) : (
								<div className={className}>{content}</div>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
