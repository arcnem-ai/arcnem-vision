import { useNavigate } from "@tanstack/react-router";
import { Archive } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ArchivedButton({ showArchived }: { showArchived: boolean }) {
	const navigate = useNavigate();
	return (
		<Button
			variant="outline"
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
			{showArchived ? "Hide archived" : "Show archived"}
		</Button>
	);
}
