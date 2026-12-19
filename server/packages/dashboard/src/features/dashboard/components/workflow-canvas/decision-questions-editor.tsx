import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";

type DecisionOptionDraft = { value: string; description?: string };
type DecisionQuestionDraft = {
	name: string;
	type: string;
	instructions: string;
	choices?: DecisionOptionDraft[];
	levels?: DecisionOptionDraft[];
};

const labelClassName =
	"mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600";

function readString(value: unknown) {
	return typeof value === "string" ? value : "";
}

function readOptions(value: unknown): DecisionOptionDraft[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.map((option) => {
		const record =
			option && typeof option === "object"
				? (option as Record<string, unknown>)
				: {};
		const description = readString(record.description);
		return description
			? { value: readString(record.value), description }
			: { value: readString(record.value) };
	});
}

export function readDecisionQuestions(value: unknown): DecisionQuestionDraft[] {
	if (!Array.isArray(value)) return [];
	return value.map((question) => {
		const record =
			question && typeof question === "object"
				? (question as Record<string, unknown>)
				: {};
		const draft: DecisionQuestionDraft = {
			name: readString(record.name),
			type: readString(record.type) || "predicate",
			instructions: readString(record.instructions),
		};
		const choices = readOptions(record.choices);
		const levels = readOptions(record.levels);
		if (choices) draft.choices = choices;
		if (levels) draft.levels = levels;
		return draft;
	});
}

function withType(
	question: DecisionQuestionDraft,
	type: string,
): DecisionQuestionDraft {
	const base = {
		name: question.name,
		type,
		instructions: question.instructions,
	};
	if (type === "choice") {
		return {
			...base,
			choices: question.choices ?? [{ value: "" }, { value: "" }],
		};
	}
	if (type === "score") {
		return {
			...base,
			levels: question.levels ?? [{ value: "low" }, { value: "high" }],
		};
	}
	return base;
}

function OptionsEditor({
	idPrefix,
	label,
	options,
	onChange,
}: {
	idPrefix: string;
	label: string;
	options: DecisionOptionDraft[];
	onChange: (options: DecisionOptionDraft[]) => void;
}) {
	const updateOption = (index: number, patch: Partial<DecisionOptionDraft>) => {
		onChange(
			options.map((option, optionIndex) => {
				if (optionIndex !== index) return option;
				const next = { ...option, ...patch };
				if (!next.description) delete next.description;
				return next;
			}),
		);
	};

	return (
		<div className="space-y-1">
			<p className={labelClassName}>{label}</p>
			{options.map((option, index) => (
				<div
					// Options have no stable ID; values are edited in place.
					// biome-ignore lint/suspicious/noArrayIndexKey: position is the identity
					key={`${idPrefix}-${index}`}
					className="grid grid-cols-[1fr_1fr_auto] gap-1"
				>
					<Input
						aria-label={`${label} ${index + 1} value`}
						value={option.value}
						onChange={(event) =>
							updateOption(index, { value: event.target.value })
						}
						placeholder="value"
					/>
					<Input
						aria-label={`${label} ${index + 1} description`}
						value={option.description ?? ""}
						onChange={(event) =>
							updateOption(index, { description: event.target.value })
						}
						placeholder="description (optional)"
					/>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() =>
							onChange(
								options.filter((_, optionIndex) => optionIndex !== index),
							)
						}
					>
						Remove
					</Button>
				</div>
			))}
			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={() => onChange([...options, { value: "" }])}
			>
				Add {label.toLowerCase().replace(/s$/, "")}
			</Button>
		</div>
	);
}

export function DecisionQuestionsEditor({
	questions,
	onChange,
}: {
	questions: DecisionQuestionDraft[];
	onChange: (questions: DecisionQuestionDraft[]) => void;
}) {
	const updateQuestion = (index: number, next: DecisionQuestionDraft) => {
		onChange(
			questions.map((question, questionIndex) =>
				questionIndex === index ? next : question,
			),
		);
	};

	return (
		<div className="space-y-2">
			<p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
				Questions
			</p>
			{questions.length === 0 ? (
				<p className="text-xs text-slate-500">Add at least one question.</p>
			) : null}
			{questions.map((question, index) => {
				const idPrefix = `canvas-decision-question-${index}`;
				return (
					<div
						key={idPrefix}
						className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-2"
					>
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
							<div>
								<label htmlFor={`${idPrefix}-name`} className={labelClassName}>
									Name
								</label>
								<Input
									id={`${idPrefix}-name`}
									value={question.name}
									onChange={(event) =>
										updateQuestion(index, {
											...question,
											name: event.target.value,
										})
									}
									placeholder="is_receipt"
								/>
							</div>
							<div>
								<p className={labelClassName}>Type</p>
								<Select
									value={question.type}
									onValueChange={(value) =>
										updateQuestion(index, withType(question, value))
									}
								>
									<SelectTrigger className="w-full min-w-0">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="predicate">predicate</SelectItem>
										<SelectItem value="choice">choice</SelectItem>
										<SelectItem value="score">score</SelectItem>
									</SelectContent>
								</Select>
							</div>
						</div>
						<div>
							<label
								htmlFor={`${idPrefix}-instructions`}
								className={labelClassName}
							>
								Instructions
							</label>
							<textarea
								id={`${idPrefix}-instructions`}
								rows={2}
								value={question.instructions}
								onChange={(event) =>
									updateQuestion(index, {
										...question,
										instructions: event.target.value,
									})
								}
								className="w-full rounded-md border border-slate-900/15 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-slate-900/40 focus:ring-2 focus:ring-sky-200"
							/>
						</div>
						{question.type === "choice" ? (
							<OptionsEditor
								idPrefix={`${idPrefix}-choice`}
								label="Choices"
								options={question.choices ?? []}
								onChange={(choices) =>
									updateQuestion(index, { ...question, choices })
								}
							/>
						) : null}
						{question.type === "score" ? (
							<OptionsEditor
								idPrefix={`${idPrefix}-level`}
								label="Levels"
								options={question.levels ?? []}
								onChange={(levels) =>
									updateQuestion(index, { ...question, levels })
								}
							/>
						) : null}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() =>
								onChange(
									questions.filter(
										(_, questionIndex) => questionIndex !== index,
									),
								)
							}
						>
							Remove question
						</Button>
					</div>
				);
			})}
			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={() =>
					onChange([
						...questions,
						{ name: "", type: "predicate", instructions: "" },
					])
				}
			>
				Add question
			</Button>
			<p className="text-[11px] text-slate-500">
				Score levels go from lowest to highest. Names start with a letter and
				use letters, digits and underscores.
			</p>
		</div>
	);
}
