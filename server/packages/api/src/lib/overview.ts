import type { PGDB } from "@arcnem-vision/db/server";
import type { Overview } from "@arcnem-vision/shared";
import type { S3Client } from "bun";
import { listDashboardDocumentPage } from "@/lib/dashboard-documents";
import { listFailingWorkflows } from "@/lib/run-results/failing-workflows";
import { listResults } from "@/lib/run-results/list-results";

const READ_LIMIT = 8;
const NEEDS_LIMIT = 20;

/** Everything that the overview of an organization shows. */
export async function readOverview(
	db: PGDB,
	s3Client: S3Client,
	{
		organizationId,
		startOfToday,
		needsLimit = NEEDS_LIMIT,
	}: { organizationId: string; startOfToday: string; needsLimit?: number },
): Promise<Overview> {
	const listRead = (since?: string) =>
		listResults(db, s3Client, {
			organizationId,
			list: "read",
			since,
			limit: READ_LIMIT,
		});
	const [failing, needsPerson, readToday] = await Promise.all([
		listFailingWorkflows(db, organizationId),
		listResults(db, s3Client, {
			organizationId,
			list: "needs_person",
			limit: needsLimit,
		}),
		listRead(startOfToday),
	]);
	const isReadToday = readToday.count > 0;
	// A quiet day shows what was read last.
	const read = isReadToday ? readToday : await listRead();
	const hasPictures =
		read.count > 0 ||
		(await listDashboardDocumentPage(db, { organizationId, limit: 1 })).rows
			.length > 0;
	return { failing, needsPerson, read, isReadToday, hasPictures };
}
