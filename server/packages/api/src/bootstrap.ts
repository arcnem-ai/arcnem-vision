import { getDB } from "@arcnem-vision/db/server";
import { bootstrapInstallation } from "@/lib/installation-bootstrap";

// `bun run bootstrap`: prepares a deployment after migrations. While the
// database has no owner it requires BOOTSTRAP_OWNER_EMAIL and
// BOOTSTRAP_ORGANIZATION_NAME to create the first one; once an owner exists the
// settings are optional and ignored. Every run also adds the example workflows
// that are missing; it never changes an existing one.
const result = await bootstrapInstallation(getDB(), {
	ownerEmail: process.env.BOOTSTRAP_OWNER_EMAIL,
	organizationName: process.env.BOOTSTRAP_ORGANIZATION_NAME,
});

if (result.owner === "skipped") {
	console.log("An owner already exists, so the owner step was skipped.");
	if (result.ignoredOwnerEmail) {
		console.log(
			`BOOTSTRAP_OWNER_EMAIL (${result.ignoredOwnerEmail}) is ignored: the bootstrap only creates the first owner. Invite other people from the dashboard.`,
		);
	}
} else {
	console.log(
		result.ownerCreated
			? "Created the owner account."
			: "The owner account already existed.",
	);
	if (result.organizationCreated) {
		console.log(`Created their organization ${result.organizationId}.`);
	}
	if (result.starterWorkflowId) {
		console.log(`Created the starter workflow ${result.starterWorkflowId}.`);
	}
}
for (const name of result.addedExamples) {
	console.log(`Added the example workflow "${name}".`);
}
process.exit(0);
