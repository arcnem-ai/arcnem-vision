import { type ReactNode, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { formatShortDate } from "@/features/documents/document-facts";
import { chunkOCRText } from "@/features/documents/ocr-text";
import type {
	OCRResultItem,
	SegmentedResultItem,
} from "@/features/documents/types";
import { MissingPicture } from "./picture-image";

/** A part under the picture. */
export function Part({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<section className="border-t py-5">
			<h2 className="mb-2 text-sm font-semibold">{title}</h2>
			{children}
		</section>
	);
}

function SegmentedResultCard({ result }: { result: SegmentedResultItem }) {
	const [imgError, setImgError] = useState(false);

	return (
		<div className="w-60 shrink-0">
			<div className="aspect-322/190 overflow-hidden rounded-lg bg-muted">
				{imgError ? (
					<MissingPicture />
				) : (
					<img
						src={result.document.thumbnailUrl}
						alt={result.document.description ?? "Segmented result"}
						className="h-full w-full object-contain"
						onError={() => setImgError(true)}
					/>
				)}
			</div>
			<div className="mt-2 flex items-center gap-2 text-sm">
				<span className="min-w-0 truncate" title={result.modelLabel}>
					{result.modelLabel}
				</span>
				<span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
					{formatShortDate(result.segmentationCreatedAt)}
				</span>
			</div>
			{result.prompt ? (
				<p className="truncate text-sm" title={result.prompt}>
					{result.prompt}
				</p>
			) : null}
			<p className="line-clamp-2 text-sm text-muted-foreground">
				{result.document.description ?? "No description yet"}
			</p>
		</div>
	);
}

function OCRResultCard({ result }: { result: OCRResultItem }) {
	const chunks = useMemo(() => chunkOCRText(result.text), [result.text]);
	const [chunkIndex, setChunkIndex] = useState(0);

	const currentChunk = chunks[chunkIndex] ?? "";
	const hasMultipleChunks = chunks.length > 1;

	return (
		<Card className="space-y-3">
			<div className="flex items-center gap-2 text-sm">
				<span className="min-w-0 truncate" title={result.modelLabel}>
					{result.modelLabel}
				</span>
				{result.avgConfidence != null ? (
					<Badge>Confidence {result.avgConfidence}%</Badge>
				) : null}
				<span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
					{formatShortDate(result.ocrCreatedAt)}
				</span>
			</div>

			<p className="wrap-anywhere whitespace-pre-wrap text-secondary-foreground">
				{currentChunk}
			</p>

			{hasMultipleChunks ? (
				<div className="flex items-center justify-between gap-3">
					<Button
						variant="outline"
						size="sm"
						onClick={() => setChunkIndex((index) => Math.max(0, index - 1))}
						disabled={chunkIndex === 0}
					>
						Previous
					</Button>
					<p className="text-sm text-muted-foreground tabular-nums">
						Part {chunkIndex + 1} of {chunks.length}
					</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() =>
							setChunkIndex((index) => Math.min(chunks.length - 1, index + 1))
						}
						disabled={chunkIndex >= chunks.length - 1}
					>
						Next
					</Button>
				</div>
			) : null}

			<details>
				<summary className="w-fit rounded-sm text-sm text-muted-foreground hover:text-foreground">
					Raw JSON
				</summary>
				<pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
					{JSON.stringify(result.result ?? {}, null, 2)}
				</pre>
			</details>
		</Card>
	);
}

/** What each model wrote, in full, from every run on the picture. */
export function ModelResults({
	ocrResults,
	ocrError,
	segmentedResults,
	segmentedError,
}: {
	/** Null while it loads. */
	ocrResults: OCRResultItem[] | null;
	ocrError: string | null;
	segmentedResults: SegmentedResultItem[] | null;
	segmentedError: string | null;
}) {
	return (
		<>
			{ocrError || !ocrResults || ocrResults.length > 0 ? (
				<Part title="Full text">
					{ocrError ? (
						<Notice tone="error">{ocrError}</Notice>
					) : ocrResults ? (
						<div className="space-y-3">
							{ocrResults.map((result) => (
								<OCRResultCard key={result.ocrResultId} result={result} />
							))}
						</div>
					) : (
						<Skeleton className="h-16 w-full" />
					)}
				</Part>
			) : null}
			{segmentedError || !segmentedResults || segmentedResults.length > 0 ? (
				<Part title="Segments">
					{segmentedError ? (
						<Notice tone="error">{segmentedError}</Notice>
					) : segmentedResults ? (
						<div className="flex gap-4 overflow-x-auto pb-2">
							{segmentedResults.map((result) => (
								<SegmentedResultCard
									key={result.segmentationId}
									result={result}
								/>
							))}
						</div>
					) : (
						<Skeleton className="aspect-322/190 w-60 rounded-lg" />
					)}
				</Part>
			) : null}
		</>
	);
}
