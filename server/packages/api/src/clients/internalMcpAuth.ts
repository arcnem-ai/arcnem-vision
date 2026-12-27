import { createHmac } from "node:crypto";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { getAPIEnvVar } from "@/env/getAPIEnvVar";

// The lock between our own services. models/shared/internalauth checks what this
// file sends, and the agents send the same.
const MIN_TOKEN_LENGTH = 32;
const ORGANIZATION_META = "arcnem-vision/organization";

/** Returns the token of the internal MCP service, or throws when it is not set. */
export function requireMcpInternalToken() {
	const token = getAPIEnvVar(API_ENV_VAR.MCP_INTERNAL_TOKEN);
	if (token.length < MIN_TOKEN_LENGTH) {
		throw new Error(
			`MCP_INTERNAL_TOKEN must have at least ${MIN_TOKEN_LENGTH} characters`,
		);
	}
	return token;
}

/** The _meta of a tool call: the organization it works for, signed. */
export function signedOrganizationMeta(organizationId: string) {
	const signature = createHmac("sha256", requireMcpInternalToken())
		.update(`organization:${organizationId}`)
		.digest("hex");
	return { [ORGANIZATION_META]: `${organizationId}.${signature}` };
}
