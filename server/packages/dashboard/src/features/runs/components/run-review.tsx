import {
	MAX_CORRECT_ANSWER,
	MAX_REVIEW_NOTE,
	type ReviewRunInput,
} from "@arcnem-vision/shared";
import { useHydrated } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LatestResult } from "@/features/runs/types";
import { useReviewRun } from "@/features/runs/use-review-run";
import { dayAndTime } from "@/lib/time";

const opposite = new Map([
	["Yes", "No"],
	["No", "Yes"],
]);

function WrongDialog({
	answer,
	question,
	isSaving,
	onClose,
	onSave,
}: Pick<LatestResult, "answer" | "question"> & {
	isSaving: boolean;
	onClose: () => void;
	onSave: (review: ReviewRunInput) => void;
}) {
	const id = useId();
	const [correctAnswer, setCorrectAnswer] = useState(
		opposite.get(answer ?? "") ?? "",
	);
	const [note, setNote] = useState("");
	return (
		<Dialog
			open
			onClose={onClose}
			busy={isSaving}
			title="What is wrong?"
			description={
				answer ? (
					<>
						{question ? `${question}: ` : null}
						<span className="font-medium text-foreground wrap-anywhere">
							{answer}
						</span>
					</>
				) : undefined
			}
		>
			<DialogBody className="space-y-4">
				{answer ? (
					<div>
						<Label htmlFor={`${id}-answer`}>Right answer, if you know it</Label>
						<Input
							id={`${id}-answer`}
							value={correctAnswer}
							maxLength={MAX_CORRECT_ANSWER}
							onChange={(event) => setCorrectAnswer(event.target.value)}
						/>
					</div>
				) : null}
				<div>
					<Label htmlFor={`${id}-note`}>Note</Label>
					<Textarea
						id={`${id}-note`}
						rows={3}
						value={note}
						maxLength={MAX_REVIEW_NOTE}
						onChange={(event) => setNote(event.target.value)}
					/>
				</div>
			</DialogBody>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={isSaving}>
					Cancel
				</Button>
				<Button
					disabled={isSaving}
					onClick={() => onSave({ verdict: "wrong", note, correctAnswer })}
				>
					{isSaving ? "Saving..." : "Save"}
				</Button>
			</DialogFooter>
		</Dialog>
	);
}

/** Only a run that finished has an answer to judge. */
export const canReview = (state: LatestResult["state"]) =>
	state === "needs_review" || state === "done";

/** Says whether an answer is right, and then who said so and when. */
export function RunReview({
	runId,
	review,
	answer,
	question,
	onChanged,
}: {
	runId: string;
	onChanged: () => void;
} & Pick<LatestResult, "review" | "answer" | "question">) {
	const save = useReviewRun();
	const [isSaving, setIsSaving] = useState(false);
	const [isWrongOpen, setIsWrongOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const saidWrongRef = useRef(false);
	// The server does not know the time zone of the reader.
	const isHydrated = useHydrated();

	const change = async (next: ReviewRunInput | null) => {
		if (isSaving) return;
		setIsSaving(true);
		if (await save(runId, next)) {
			saidWrongRef.current = next?.verdict === "wrong";
			setIsWrongOpen(false);
			onChanged();
		}
		setIsSaving(false);
	};

	// "Wrong" goes away with the answer of the server, and the focus with it.
	useEffect(() => {
		if (!review || !saidWrongRef.current) return;
		saidWrongRef.current = false;
		buttonRef.current?.focus({ preventScroll: true });
	}, [review]);

	return (
		<div className="space-y-2">
			{review ? (
				<div className="text-sm text-muted-foreground">
					<p>
						{review.verdict === "wrong" ? "Wrong" : "Looks right"}, says{" "}
						{review.by ?? "somebody who left"}
						{isHydrated ? (
							<>
								{" · "}
								<time dateTime={review.at} className="tabular-nums">
									{dayAndTime(review.at)}
								</time>
							</>
						) : null}
					</p>
					{review.correctAnswer ? (
						<p className="mt-1 wrap-anywhere">
							Right answer:{" "}
							<span className="font-medium text-foreground">
								{review.correctAnswer}
							</span>
						</p>
					) : null}
					{review.note ? (
						<p className="mt-1 whitespace-pre-line wrap-anywhere text-secondary-foreground">
							{review.note}
						</p>
					) : null}
				</div>
			) : null}
			<div className="flex flex-wrap gap-2">
				{/* One button in both states and never disabled, so it keeps the focus. */}
				<Button
					ref={buttonRef}
					variant="outline"
					aria-busy={isSaving}
					onClick={() => void change(review ? null : { verdict: "right" })}
				>
					{review ? "Take back" : "Looks right"}
				</Button>
				{review ? null : (
					<Button variant="outline" onClick={() => setIsWrongOpen(true)}>
						Wrong
					</Button>
				)}
			</div>
			{isWrongOpen ? (
				<WrongDialog
					answer={answer}
					question={question}
					isSaving={isSaving}
					onClose={() => setIsWrongOpen(false)}
					onSave={(next) => void change(next)}
				/>
			) : null}
		</div>
	);
}
