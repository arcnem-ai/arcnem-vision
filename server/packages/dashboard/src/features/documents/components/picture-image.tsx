import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

export const pictureGridClassName =
	"grid grid-cols-1 gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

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
