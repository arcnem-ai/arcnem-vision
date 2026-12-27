import type { WorkflowAgreement } from "@arcnem-vision/shared";
import { Dialog, DialogBody } from "@/components/ui/dialog";
import { Table, TableCell, TableHead } from "@/components/ui/table";
import { shortDay } from "@/lib/time";

type Counts = Pick<WorkflowAgreement, "right" | "wrong">;

/** "92% of 25": the count says how much the share can be trusted. */
export function agreedShare(counts: Counts[]) {
	const right = counts.reduce((sum, count) => sum + count.right, 0);
	const all = counts.reduce((sum, count) => sum + count.wrong, right);
	return `${Math.round((right / all) * 100)}% of ${all}`;
}

/** How often people agreed, for each version, step and model of a workflow. */
export function AgreementDialog({
	workflowName,
	agreements,
	onClose,
}: {
	workflowName: string;
	agreements: WorkflowAgreement[];
	onClose: () => void;
}) {
	return (
		<Dialog
			open
			onClose={onClose}
			title={workflowName}
			description="How often people said that an answer is right"
			className="max-w-3xl"
		>
			<DialogBody>
				<Table>
					<thead>
						<tr>
							{["Version", "Agreed", "Step", "Model", "Right", "Wrong"].map(
								(name) => (
									<TableHead key={name}>{name}</TableHead>
								),
							)}
						</tr>
					</thead>
					<tbody>
						{agreements.map((line, index) => (
							<tr key={JSON.stringify([line.version, line.step, line.model])}>
								<TableCell className="whitespace-nowrap">
									{index > 0 &&
									agreements[index - 1]?.version ===
										line.version ? null : line.version ? (
										<>
											<span title={line.version}>
												{line.version.slice(0, 7)}
											</span>
											<span className="text-muted-foreground">
												{" "}
												since {shortDay(line.versionSince)}
											</span>
										</>
									) : (
										<span className="text-muted-foreground">Not known</span>
									)}
								</TableCell>
								<TableCell className="font-medium whitespace-nowrap">
									{agreedShare([line])}
								</TableCell>
								{[line.step, line.model].map((text, place) => (
									<TableCell key={place === 0 ? "step" : "model"}>
										{text ?? (
											<span className="text-muted-foreground">Not known</span>
										)}
									</TableCell>
								))}
								<TableCell>{line.right}</TableCell>
								<TableCell>{line.wrong}</TableCell>
							</tr>
						))}
					</tbody>
				</Table>
			</DialogBody>
		</Dialog>
	);
}
