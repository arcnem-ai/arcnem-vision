import { useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { parsePicturesSearch } from "@/features/dashboard/dashboard-navigation";

function isTyping(target: EventTarget | null) {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable ||
			["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
	);
}

/**
 * Searches the pictures from every section. The address holds the search, so
 * the same search again changes nothing there and asks with `onSearchAgain`.
 */
export function PictureSearch({
	onSearchAgain,
}: {
	onSearchAgain: () => void;
}) {
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	// Outside Pictures nothing has checked the address yet.
	const { q = "" } = parsePicturesSearch(useSearch({ strict: false }));
	const [draft, setDraft] = useState(q);
	const inputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => setDraft(q), [q]);

	useEffect(() => {
		const focusSearch = (event: KeyboardEvent) => {
			if (
				event.key !== "/" ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				isTyping(event.target) ||
				document.querySelector('[role="dialog"]')
			) {
				return;
			}
			event.preventDefault();
			inputRef.current?.focus();
		};
		window.addEventListener("keydown", focusSearch);
		return () => window.removeEventListener("keydown", focusSearch);
	}, []);

	const search = (text: string) => {
		const nextQuery = text.trim();
		if (nextQuery && nextQuery === q && matchRoute({ to: "/pictures" })) {
			onSearchAgain();
			return;
		}
		void navigate({
			to: "/pictures",
			search: (previous) => ({
				...parsePicturesSearch(previous),
				showArchived: previous.showArchived,
				q: nextQuery || undefined,
			}),
		});
	};

	return (
		<search className="relative min-w-0 flex-1 lg:w-70 lg:flex-none">
			<form
				onSubmit={(event) => {
					event.preventDefault();
					search(draft);
				}}
			>
				<Search
					aria-hidden="true"
					className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					ref={inputRef}
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					placeholder="Search pictures"
					aria-label="Search pictures"
					aria-keyshortcuts="/"
					enterKeyHint="search"
					className="border-transparent bg-muted pr-9 pl-8.5"
				/>
				{draft ? (
					<button
						type="button"
						aria-label="Clear search"
						className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
						onClick={() => {
							setDraft("");
							inputRef.current?.focus();
							if (q) search("");
						}}
					>
						<X />
					</button>
				) : (
					<span
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded-sm border bg-background px-1.5 font-sans text-xs font-medium text-muted-foreground lg:block"
					>
						/
					</span>
				)}
			</form>
		</search>
	);
}
