import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

export function MissingPicture() {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-1 text-sm text-muted-foreground">
			<ImageIcon />
			Unable to load
		</div>
	);
}

/**
 * A picture that fills its frame. A tall one, such as a receipt, is shown whole.
 * The link can end before a lazy image scrolls into view: `onError` asks for the
 * current link, and the image is missing only if that fails too.
 */
export function PictureImage({
	url,
	alt,
	onError,
}: {
	url: string;
	alt: string;
	onError: () => void;
}) {
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	const [isTall, setIsTall] = useState(false);
	const measure = (image: HTMLImageElement | null) => {
		if (image?.naturalWidth) {
			setIsTall(image.naturalHeight > image.naturalWidth);
		}
	};

	if (failedUrl === url) return <MissingPicture />;
	return (
		<img
			// An image of the first page can be complete before React listens.
			ref={measure}
			loading="lazy"
			src={url}
			alt={alt}
			className={cn(
				"h-full w-full",
				isTall ? "object-contain py-3" : "object-cover",
			)}
			onLoad={(event) => measure(event.currentTarget)}
			onError={() => {
				setFailedUrl(url);
				onError();
			}}
		/>
	);
}

/** The small picture at the start of a row. */
export function Thumbnail({
	url,
	onError,
}: {
	/** Null when there is no picture. */
	url: string | null;
	onError: () => void;
}) {
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	return (
		<span className="picture-edge block h-9 w-13.5 shrink-0 overflow-hidden rounded-sm bg-muted">
			{url && failedUrl !== url ? (
				<img
					loading="lazy"
					src={url}
					// The name is beside it.
					alt=""
					className="h-full w-full object-cover"
					onError={() => {
						setFailedUrl(url);
						onError();
					}}
				/>
			) : (
				<span className="grid h-full place-items-center text-muted-foreground">
					<ImageIcon aria-hidden="true" />
				</span>
			)}
		</span>
	);
}
