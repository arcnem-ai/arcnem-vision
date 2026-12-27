import { Disclosure } from "@/components/ui/disclosure";

/** Stored data as it is, folded until somebody asks for it. */
export function JsonDetails({ title, data }: { title: string; data: unknown }) {
	return (
		<Disclosure title={title}>
			<pre className="max-h-64 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">
				{JSON.stringify(data, null, 2)}
			</pre>
		</Disclosure>
	);
}
