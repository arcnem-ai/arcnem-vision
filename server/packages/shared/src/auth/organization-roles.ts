/** Whether a member may do what costs the organization more than one run. */
export function isOwnerOrAdmin(role: string | null | undefined) {
	return (role ?? "")
		.split(",")
		.some((name) => ["owner", "admin"].includes(name.trim()));
}

/**
 * Whether a member may add a model. The catalog is shared by every organization
 * and the installation's owner pays for its use. Better Auth stores several
 * roles as one comma-separated text.
 */
export const canAddModels = isOwnerOrAdmin;
