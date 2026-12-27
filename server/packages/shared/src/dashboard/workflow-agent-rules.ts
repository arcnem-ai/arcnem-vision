import { RE2JS } from "re2js";
import type { WorkflowNodeConfig } from "../contracts/dashboard";
import { isRecord } from "./workflow-normalization-shared";

// Rules that the Go runtime applies when it builds or runs a graph:
// models/agents/graphs/worker_output.go, build_graph_assemble.go and
// build_graph_validate.go.
// server/packages/db/queries/workflows-refused-by-save.sql finds stored rows
// that break them. Change the three together.

const JSON_TYPES = [
	"string",
	"number",
	"integer",
	"boolean",
	"array",
	"object",
	"null",
];

type Keyword = { needs: string; accepts: (value: unknown) => boolean };

const object: Keyword = { needs: "an object", accepts: isRecord };
const boolean: Keyword = {
	needs: "true or false",
	accepts: (value) => typeof value === "boolean",
};
const number: Keyword = {
	needs: "a number",
	accepts: (value) => typeof value === "number",
};
const integer: Keyword = {
	needs: "a whole number",
	accepts: Number.isInteger,
};
const strings: Keyword = {
	needs: "a list of strings",
	accepts: (value) =>
		Array.isArray(value) && value.every((item) => typeof item === "string"),
};
const any: Keyword = { needs: "a value", accepts: () => true };

const ROOT_KEYWORDS: Record<string, Keyword> = {
	type: any,
	properties: object,
	required: strings,
	additionalProperties: boolean,
};

const PROPERTY_KEYWORDS: Record<string, Keyword> = {
	...ROOT_KEYWORDS,
	enum: {
		needs: "a list of strings",
		accepts: (value) =>
			Array.isArray(value) &&
			value.every((item) => typeof item === "string" || item === null),
	},
	items: object,
	minimum: number,
	maximum: number,
	exclusiveMinimum: number,
	pattern: {
		needs:
			"a regular expression that Go supports, without lookaheads, lookbehinds and back-references",
		accepts: (value) => typeof value === "string" && isGoPattern(value),
	},
	minLength: integer,
	maxItems: integer,
	uniqueItems: boolean,
};

/** The agents' maxNodeIterations in run_limits.go. They run a higher one with this. */
export const MAX_NODE_ITERATIONS = 25;

// re2js is a port of Go's regexp package. The regular expressions of JavaScript
// differ: they allow (?=a) and refuse (?i)a. The version is pinned because it
// decides what is refused. Of the syntax of Go 1.27 it lacks only long Unicode
// names, such as \p{Letter} for \p{L}, and \p{ASCII}.
function isGoPattern(pattern: string) {
	try {
		RE2JS.compile(pattern);
		return true;
	} catch {
		return false;
	}
}

type AgentNode = {
	nodeKey: string;
	nodeType: string;
	config: WorkflowNodeConfig;
};

/** Throws when the agents would refuse the graph. Expects normalized nodes. */
export function validateAgentRules(
	nodes: AgentNode[],
	edges: { fromNode: string }[],
) {
	const supervisorByMember = new Map<string, string>();
	for (const { nodeKey, nodeType, config } of nodes) {
		if (Number(config.max_iterations) > MAX_NODE_ITERATIONS) {
			throw new Error(
				`Node "${nodeKey}" max_iterations must be ${MAX_NODE_ITERATIONS} or less.`,
			);
		}
		if (nodeType === "worker") validateWorkerOutput(nodeKey, config);
		if (nodeType !== "supervisor") continue;
		for (const member of config.members as string[]) {
			const other = supervisorByMember.get(member);
			if (other) {
				throw new Error(
					`Worker "${member}" is a member of two supervisors: "${other}" and "${nodeKey}".`,
				);
			}
			supervisorByMember.set(member, nodeKey);
		}
	}
	// A run follows every edge of a node, and fails at a node without one. A
	// supervisor and a condition choose their next node from their config, and a
	// member returns to its supervisor.
	const fromNodes = new Set(edges.map((edge) => edge.fromNode));
	for (const { nodeKey, nodeType } of nodes) {
		if (
			nodeType !== "supervisor" &&
			nodeType !== "condition" &&
			!supervisorByMember.has(nodeKey) &&
			!fromNodes.has(nodeKey)
		) {
			throw new Error(
				`Node "${nodeKey}" leads nowhere. Connect it to another node or to END.`,
			);
		}
	}
}

function validateWorkerOutput(nodeKey: string, config: WorkflowNodeConfig) {
	const schema = config.output_schema;
	const strict = config.provider_strict_output === true;
	const label = `Worker "${nodeKey}" output_schema`;
	if (schema == null) {
		if (strict) {
			throw new Error(
				`Worker "${nodeKey}" provider_strict_output requires output_schema.`,
			);
		}
		return;
	}
	if (!isRecord(schema)) throw new Error(`${label} must be an object.`);
	const type = schema.type ?? "";
	if (type !== "object" && (type !== "" || strict)) {
		throw new Error(`${label} must declare type object.`);
	}
	validateKeywords(label, schema, ROOT_KEYWORDS);
	validateChildren(label, "", schema);
	if (strict) validateStrictObject(label, "", schema);
}

function validateKeywords(
	label: string,
	schema: Record<string, unknown>,
	keywords: Record<string, Keyword>,
) {
	for (const [name, value] of Object.entries(schema)) {
		if (!Object.hasOwn(keywords, name)) {
			throw new Error(
				`${label} uses the unsupported keyword "${name}". Use ${Object.keys(keywords).join(", ")}.`,
			);
		}
		// Go reads null as a missing keyword.
		if (value !== null && !keywords[name]?.accepts(value)) {
			throw new Error(`${label} "${name}" must be ${keywords[name]?.needs}.`);
		}
	}
}

function validateChildren(
	label: string,
	path: string,
	schema: Record<string, unknown>,
) {
	for (const [name, property] of Object.entries(schema.properties ?? {})) {
		validateProperty(label, path ? `${path}.${name}` : name, property);
	}
	if (schema.items != null) validateProperty(label, `${path}[]`, schema.items);
}

function validateProperty(label: string, path: string, property: unknown) {
	const field = `${label} field "${path}"`;
	if (!isRecord(property)) throw new Error(`${field} must be an object.`);
	validateKeywords(field, property, PROPERTY_KEYWORDS);
	// Without a type that it knows, a worker refuses every value of the field.
	const types = readTypes(property);
	if (
		!types.every((type) => typeof type === "string") ||
		!types.some((type) => JSON_TYPES.includes(type))
	) {
		throw new Error(`${field} needs a type: ${JSON_TYPES.join(", ")}.`);
	}
	validateChildren(label, path, property);
}

function readTypes(schema: Record<string, unknown>): unknown[] {
	return Array.isArray(schema.type) ? schema.type : [schema.type];
}

// Expects a schema that passed the checks above.
function validateStrictObject(
	label: string,
	path: string,
	schema: Record<string, unknown>,
) {
	const object = path
		? `${label} strict object "${path}"`
		: `${label} (strict)`;
	if (schema.additionalProperties !== false) {
		throw new Error(`${object} must set additionalProperties to false.`);
	}
	const properties = (schema.properties ?? {}) as Record<
		string,
		Record<string, unknown>
	>;
	const required = (schema.required ?? []) as string[];
	for (const name of required) {
		if (!Object.hasOwn(properties, name)) {
			throw new Error(`${object} requires the unknown field "${name}".`);
		}
	}
	for (const [name, property] of Object.entries(properties)) {
		if (!required.includes(name)) {
			throw new Error(`${object} must require field "${name}".`);
		}
		validateStrictProperty(label, path ? `${path}.${name}` : name, property);
	}
}

function validateStrictProperty(
	label: string,
	path: string,
	property: Record<string, unknown>,
) {
	const types = readTypes(property);
	if (types.includes("object")) validateStrictObject(label, path, property);
	if (property.items != null) {
		validateStrictProperty(
			label,
			`${path}[]`,
			property.items as Record<string, unknown>,
		);
	} else if (types.includes("array")) {
		throw new Error(`${label} strict array "${path}" must define items.`);
	}
}
