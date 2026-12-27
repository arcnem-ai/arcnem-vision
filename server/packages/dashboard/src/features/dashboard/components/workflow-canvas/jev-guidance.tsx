/** What to know before a decision node relies on a Jev model. */
export function JevGuidance({ readsImage }: { readsImage: boolean }) {
	return (
		<div className="mt-2 space-y-2 text-[11px] leading-relaxed text-slate-600">
			{readsImage ? (
				<p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
					<strong>Experimental:</strong> TypeSafe does not call image input
					ready for production yet. Images are scaled down to at most 1568
					pixels per side; a side under 280 pixels fails the run. So does a
					format other than PNG, JPEG or GIF, such as WebP.
				</p>
			) : null}
			<p>Known weak spots of Jev:</p>
			<ul className="list-disc space-y-1 pl-4">
				<li>It does not count reliably. Count in a tool instead.</li>
				<li>
					It leans toward the first choice. Change the order and check that the
					answer stays the same.
				</li>
				<li>Text inside an image or the input can move its answer.</li>
			</ul>
			<p>Never let its answer alone approve something that cannot be undone.</p>
		</div>
	);
}
