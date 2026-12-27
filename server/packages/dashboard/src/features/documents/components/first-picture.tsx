import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useState } from "react";
import { PartHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { createProject } from "@/features/dashboard/server-fns";
import type { Reader } from "@/features/documents/readers";
import { cn, errorMessage } from "@/lib/utils";

function FirstProject() {
	const router = useRouter();
	const createProjectFn = useServerFn(createProject);
	const [name, setName] = useState("");
	const [isCreating, setIsCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);
	return (
		<form
			className="max-w-sm space-y-4"
			onSubmit={(event) => {
				event.preventDefault();
				setIsCreating(true);
				setError(null);
				void createProjectFn({ data: { name } })
					.then(() => router.invalidate())
					.catch((caught) =>
						setError(errorMessage(caught, "The project could not be created.")),
					)
					.finally(() => setIsCreating(false));
			}}
		>
			<div>
				<Label htmlFor="first-project-name">First project</Label>
				<Input
					id="first-project-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder="Warehouse intake"
					autoComplete="off"
					disabled={isCreating}
					required
				/>
			</div>
			{error ? <Notice tone="error">{error}</Notice> : null}
			<Button type="submit" disabled={isCreating}>
				{isCreating ? "Creating..." : "Create project"}
			</Button>
		</form>
	);
}

/**
 * The page before the first picture: the place where it will be, and what will
 * read it.
 */
export function FirstPicture({
	hasProject,
	readers,
	readerId,
	onReaderChange,
	onFiles,
	addButton,
}: {
	hasProject: boolean;
	readers: Reader[];
	readerId: string | undefined;
	onReaderChange: (readerId: string) => void;
	onFiles: (files: File[]) => void;
	addButton: ReactNode;
}) {
	const [isOver, setIsOver] = useState(false);
	if (!hasProject) return <FirstProject />;
	return (
		<div className="grid gap-x-6 gap-y-8 lg:grid-cols-3 xl:grid-cols-4">
			<section>
				<PartHead title="Your first picture" />
				{/* biome-ignore lint/a11y/noStaticElementInteractions: the button inside does the same with the keyboard */}
				<div
					className={cn(
						"draw grid aspect-322/190 place-items-center rounded-lg border transition-colors",
						isOver && "border-foreground bg-muted",
					)}
					onDragOver={(event) => {
						event.preventDefault();
						setIsOver(true);
					}}
					onDragLeave={() => setIsOver(false)}
					onDrop={(event) => {
						event.preventDefault();
						setIsOver(false);
						onFiles([...event.dataTransfer.files]);
					}}
				>
					{addButton}
				</div>
				<p className="mt-2.5 text-sm text-muted-foreground">
					JPG, PNG or WebP, up to 10 MB
				</p>
			</section>
			<section className="min-w-0 lg:col-span-2">
				<PartHead title="Read it with" />
				{readers.length === 0 ? (
					<p className="border-t pt-3 text-secondary-foreground">
						There is no workflow yet.{" "}
						<Link
							to="/workflows"
							className="rounded-sm text-foreground underline underline-offset-4"
						>
							Create one
						</Link>{" "}
						to get an answer for each picture.
					</p>
				) : (
					<fieldset className="border-t">
						<legend className="sr-only">Read it with</legend>
						{readers.map((reader) => (
							<label
								key={reader.id}
								className="relative block cursor-pointer border-b px-3 py-2.5 transition-colors before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 hover:bg-muted has-checked:bg-muted has-checked:before:bg-here has-focus-visible:z-10 has-focus-visible:outline-2 has-focus-visible:outline-ring"
							>
								<input
									type="radio"
									name="first-picture-reader"
									className="sr-only"
									checked={reader.id === readerId}
									onChange={() => onReaderChange(reader.id)}
								/>
								<span className="block font-medium">{reader.name}</span>
								{reader.description ? (
									<span className="block text-sm text-secondary-foreground">
										{reader.description}
									</span>
								) : null}
							</label>
						))}
					</fieldset>
				)}
			</section>
		</div>
	);
}
