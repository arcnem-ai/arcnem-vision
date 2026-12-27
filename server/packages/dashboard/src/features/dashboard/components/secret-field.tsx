import { Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

/** A secret that is shown once, with the button that copies it. */
export function SecretField({ value }: { value: string }) {
	const [state, setState] = useState<"new" | "copied" | "blocked">("new");
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(value);
			setState("copied");
		} catch {
			setState("blocked");
		}
	};
	return (
		<div className="space-y-3">
			<code className="block rounded-md bg-muted px-3 py-2 font-mono text-sm break-all">
				{value}
			</code>
			<Button variant="outline" onClick={() => void copy()}>
				<Copy />
				<span aria-live="polite">
					{state === "copied" ? "Copied" : "Copy secret"}
				</span>
			</Button>
			{state === "blocked" ? (
				<Notice tone="error">
					The browser does not allow copying here. Select the secret and copy
					it.
				</Notice>
			) : null}
		</div>
	);
}
