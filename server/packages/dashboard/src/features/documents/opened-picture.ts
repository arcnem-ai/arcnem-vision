import type { MouseEvent } from "react";

const OPENING_MS = 200;

/** The picture a person pressed, and where it was, until its page shows it. */
export type OpenedPicture = {
	id: string;
	/** The page shows the same file, which the browser already has. */
	src: string;
	ratio: number;
	/** How wide the whole picture was, also when its frame cut it off. */
	imageWidth: number;
	frame: DOMRect;
	startedAt: number | null;
};

let opened: OpenedPicture | null = null;

/** Call it when a link to a picture is pressed, with what holds the picture. */
export function rememberOpened(
	event: MouseEvent,
	id: string,
	holder: Element | null,
) {
	opened = null;
	// These open another tab or window.
	if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	const image = holder?.querySelector("img");
	const frame = image?.parentElement?.getBoundingClientRect();
	if (!image?.naturalWidth || !frame) return;
	const { objectFit, paddingTop, paddingBottom } = getComputedStyle(image);
	const height =
		frame.height -
		Number.parseFloat(paddingTop) -
		Number.parseFloat(paddingBottom);
	const fit = objectFit === "contain" ? Math.min : Math.max;
	opened = {
		id,
		src: image.currentSrc || image.src,
		ratio: image.naturalWidth / image.naturalHeight,
		imageWidth:
			image.naturalWidth *
			fit(frame.width / image.naturalWidth, height / image.naturalHeight),
		frame,
		startedAt: null,
	};
}

export function findOpened(id: string) {
	return opened?.id === id ? opened : null;
}

/**
 * Lets the picture grow from where it was pressed. `stage` is what is moved, `image`
 * the whole picture inside it. A page that is built twice goes on where it was.
 */
export function growFrom(
	picture: OpenedPicture,
	stage: HTMLElement,
	image: HTMLElement,
) {
	const now = performance.now();
	picture.startedAt ??= now;
	const elapsed = now - picture.startedAt;
	if (
		picture !== opened ||
		elapsed >= OPENING_MS ||
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	) {
		opened = null;
		return;
	}
	const to = stage.getBoundingClientRect();
	const inner = image.getBoundingClientRect();
	const { frame } = picture;
	const scale = picture.imageWidth / inner.width;
	// The middle of the picture is the middle of both frames.
	const x = inner.left + inner.width / 2 - to.left;
	const y = inner.top + inner.height / 2 - to.top;
	const halfWidth = frame.width / scale / 2;
	const halfHeight = frame.height / scale / 2;
	const moveX = frame.left + frame.width / 2 - (to.left + x);
	// A new page starts at its top, but it may not be there yet.
	const moveY = frame.top + frame.height / 2 - (to.top + window.scrollY + y);
	const { borderRadius } = getComputedStyle(stage);
	const shared = { transformOrigin: `${x}px ${y}px`, zIndex: 20 };
	stage.animate(
		[
			{
				...shared,
				transform: `translate(${moveX}px, ${moveY}px) scale(${scale})`,
				clipPath: `inset(${y - halfHeight}px ${to.width - x - halfWidth}px ${to.height - y - halfHeight}px ${x - halfWidth}px round ${Number.parseFloat(borderRadius) / scale}px)`,
			},
			{
				...shared,
				transform: "translate(0, 0) scale(1)",
				clipPath: `inset(0px 0px 0px 0px round ${borderRadius})`,
			},
		],
		{ duration: OPENING_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
	).currentTime = elapsed;
}
