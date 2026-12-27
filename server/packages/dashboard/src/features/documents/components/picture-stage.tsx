import {
	type CSSProperties,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { placeLabel, type Rect } from "@/features/documents/label-placement";
import {
	growFrom,
	type OpenedPicture,
} from "@/features/documents/opened-picture";
import {
	findRowAt,
	type PictureRow,
} from "@/features/documents/picture-findings";
import { cn } from "@/lib/utils";
import { MissingPicture } from "./picture-image";
import { isPointing } from "./picture-rows";

type PlacedRow = PictureRow & { box: NonNullable<PictureRow["box"]> };

const hasPlace = (row: PictureRow): row is PlacedRow => row.box !== null;

function toStyle([left, top, right, bottom]: PlacedRow["box"]) {
	return {
		left: `${left * 100}%`,
		top: `${top * 100}%`,
		width: `${(right - left) * 100}%`,
		height: `${(bottom - top) * 100}%`,
	};
}

/** When outline number `index` of a new answer is drawn. */
export function arrivalOf(index: number, count: number) {
	return 100 + Math.round(index * Math.min(40, 200 / count));
}

/**
 * The picture with the outlines of its findings. The page keeps which finding is
 * active; the lists beside the picture do with the keyboard what the pointer does
 * here.
 */
export function PictureStage({
	src,
	alt,
	rows,
	outlined,
	active,
	opened = null,
	isArriving = false,
	onPoint,
	onPick,
	onImageError,
}: {
	src: string;
	alt: string;
	rows: PictureRow[];
	/** What has an outline while no finding is active. */
	outlined: PictureRow[];
	active: PictureRow | null;
	/** Where the picture was pressed. It grows from there. */
	opened?: OpenedPicture | null;
	/** The outlines are new and are drawn one after the other. */
	isArriving?: boolean;
	onPoint: (row: PictureRow | null) => void;
	onPick: (row: PictureRow | null) => void;
	onImageError: () => void;
}) {
	const stageRef = useRef<HTMLDivElement | null>(null);
	const frameRef = useRef<HTMLDivElement | null>(null);
	const imageRef = useRef<HTMLImageElement | null>(null);
	const [ratio, setRatio] = useState(opened?.ratio ?? null);
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const [isOverArea, setIsOverArea] = useState(false);
	const shown = (active ? [active] : outlined).filter(hasPlace);
	const isDrawn = isArriving && !active;

	const grow = useEffectEvent(() => {
		if (opened && stageRef.current && frameRef.current) {
			growFrom(opened, stageRef.current, frameRef.current);
		}
	});
	useLayoutEffect(() => grow(), []);

	const readRatio = () => {
		const image = imageRef.current;
		if (image?.naturalHeight) {
			setRatio(image.naturalWidth / image.naturalHeight);
		}
	};
	// A picture from the cache can be there before the page listens for it.
	useEffect(readRatio, []);

	const rowAt = (event: { clientX: number; clientY: number }) => {
		const frame = frameRef.current?.getBoundingClientRect();
		if (!frame) return null;
		return findRowAt(
			rows,
			(event.clientX - frame.left) / frame.width,
			(event.clientY - frame.top) / frame.height,
		);
	};

	return (
		<div
			ref={stageRef}
			className="picture-edge relative flex justify-center overflow-hidden rounded-lg bg-muted [--stage-height:45dvh] lg:[--stage-height:max(520px,calc(100dvh-200px))]"
		>
			{failedSrc === src ? (
				<div className="h-(--stage-height)">
					<MissingPicture />
				</div>
			) : (
				// biome-ignore lint/a11y/noStaticElementInteractions: the rows of the lists do the same with the keyboard
				// biome-ignore lint/a11y/useKeyWithClickEvents: the rows of the lists do the same with the keyboard
				<div
					ref={frameRef}
					className={cn(
						"relative overflow-hidden",
						isOverArea && "cursor-pointer",
						ratio === null && "aspect-3/2 w-full",
					)}
					style={
						ratio === null
							? undefined
							: {
									aspectRatio: ratio,
									width: `min(100%, calc(var(--stage-height) * ${ratio}))`,
								}
					}
					onPointerMove={(event) => {
						if (!isPointing(event)) return;
						const row = rowAt(event);
						setIsOverArea(row !== null);
						onPoint(row);
					}}
					onPointerLeave={() => {
						setIsOverArea(false);
						onPoint(null);
					}}
					onClick={(event) => onPick(rowAt(event))}
				>
					<img
						ref={imageRef}
						src={src}
						alt={alt}
						className={cn("size-full", ratio === null && "opacity-0")}
						onLoad={readRatio}
						onError={() => {
							setFailedSrc(src);
							onImageError();
						}}
					/>
					{ratio === null ? null : (
						<div aria-hidden="true" className="pointer-events-none">
							{active?.box ? (
								<div
									className="finding-spotlight absolute animate-in fade-in-0"
									style={toStyle(active.box)}
								/>
							) : null}
							{shown.map((row, index) => (
								<div
									key={row.id}
									data-outline={row.id}
									className={cn("finding-outline absolute", isDrawn && "draw")}
									style={
										{
											...toStyle(row.box),
											"--arrive": `${arrivalOf(index, shown.length)}ms`,
										} as CSSProperties
									}
								/>
							))}
							<Labels
								rows={shown}
								isActive={active !== null}
								arrival={isDrawn ? arrivalOf(shown.length, shown.length) : null}
							/>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * Puts each label where it covers no outlined area. At rest, plain text has none, and
 * without room for all of them none is shown.
 */
function Labels({
	rows,
	isActive,
	arrival,
}: {
	rows: PlacedRow[];
	isActive: boolean;
	/** When the labels of new outlines come, in milliseconds. */
	arrival: number | null;
}) {
	const layerRef = useRef<HTMLDivElement | null>(null);
	const [, setLayouts] = useState(0);
	const labelled = isActive ? rows : rows.filter((row) => !row.isRepeating);

	// The width of a label depends on the font, its place on the size of the picture.
	useEffect(() => {
		const again = () => setLayouts((count) => count + 1);
		const observer = new ResizeObserver(again);
		if (layerRef.current) observer.observe(layerRef.current);
		void document.fonts?.ready.then(again);
		return () => observer.disconnect();
	}, []);

	useLayoutEffect(() => {
		const layer = layerRef.current;
		if (!layer) return;
		const picture = { width: layer.clientWidth, height: layer.clientHeight };
		const toArea = ({ box: [left, top, right, bottom] }: PlacedRow): Rect => ({
			x: left * picture.width,
			y: top * picture.height,
			width: (right - left) * picture.width,
			height: (bottom - top) * picture.height,
		});
		const areas = rows.map(toArea);
		const elements = labelled.map(
			(_, index) => layer.children[index] as HTMLElement,
		);
		const placed: Rect[] = [];
		labelled.forEach((row, index) => {
			const element = elements[index] as HTMLElement;
			const label = {
				width: element.offsetWidth,
				height: element.offsetHeight,
			};
			const place = placeLabel({
				area: toArea(row),
				label,
				picture,
				taken: [...areas, ...placed],
				above: isActive && row.kind === "area",
			});
			if (!place) return;
			element.style.left = `${place.x}px`;
			element.style.top = `${place.y}px`;
			placed.push({ ...place, ...label });
		});
		// Labels on only some of the outlines look like a mistake.
		const isComplete = placed.length === labelled.length;
		for (const element of elements) {
			element.style.visibility = isComplete ? "visible" : "hidden";
		}
	});

	return (
		<div
			ref={layerRef}
			className={cn("absolute inset-0", arrival !== null && "arrive")}
			style={{ "--arrive": `${arrival ?? 0}ms` } as CSSProperties}
		>
			{labelled.map((row) => (
				<span
					key={row.id}
					data-label={row.id}
					className="invisible absolute flex h-5 items-center gap-1.5 rounded-sm border bg-background px-1.5 text-xs font-medium whitespace-nowrap text-foreground tabular-nums"
				>
					{row.label}
					{isActive && row.value && row.value !== row.label ? (
						<span className="font-normal text-muted-foreground">
							{row.value}
						</span>
					) : null}
				</span>
			))}
		</div>
	);
}
