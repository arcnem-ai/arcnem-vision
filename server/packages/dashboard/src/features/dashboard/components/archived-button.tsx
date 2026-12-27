import { useNavigate } from "@tanstack/react-router";
import { Archive } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ArchivedButton({ showArchived }: { showArchived: boolean }) {
	const navigate = useNavigate();
	return (
		<Button
			variant="ghost"
			// Alone, its words end where the page ends.
			className="last:-mr-3"
			onClick={() =>
				void navigate({
					to: ".",
					search: (previous) => ({
						...previous,
						showArchived: showArchived ? undefined : true,
					}),
					resetScroll: false,
				})
			}
		>
			<Archive />
			<span className="max-sm:sr-only">
				{showArchived ? "Hide archived" : "Show archived"}
			</span>
		</Button>
	);
}
