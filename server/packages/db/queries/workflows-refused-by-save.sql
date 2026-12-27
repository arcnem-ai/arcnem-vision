-- Lists the stored workflows and templates that a save refuses since the
-- editor applies the rules of the agents. One SELECT that writes nothing. No rows means that nothing stored breaks the rules.
--
--   PGOPTIONS='-c default_transaction_read_only=on' \
--     psql "$DATABASE_URL" -f workflows-refused-by-save.sql
--
-- A listed workflow still opens. Every run of it fails, except for
-- max_iterations: the agents run it with the highest limit. Before the agents
-- refused a node that leads nowhere and an unsupported pattern, only a
-- run that reached that node or that field failed. A listed template still opens, but no workflow can start from it until it is repaired.
--
-- The rules are those of packages/shared/src/dashboard/workflow-agent-rules.ts.
-- Templates now also go through the catalog check that workflows always had. Of
-- that check this query covers models, tools and state reducers. It does not
-- cover the other config values or what a model is able to do.
--
-- Of a pattern it lists the syntax that Go does not have: lookaheads,
-- lookbehinds, back-references and unknown escapes. It does not list other
-- mistakes, such as a missing parenthesis or [\b], which a save also refuses.

WITH RECURSIVE nodes AS (
	SELECT 'workflow' AS kind, graph.id, graph.name, graph.organization_id,
		graph.archived_at IS NOT NULL AS archived, node.node_key, node.node_type,
		node.config, node.model_id::text AS model_id, '[]'::jsonb AS tool_ids
	FROM agent_graphs graph
	JOIN agent_graph_nodes node ON node.agent_graph_id = graph.id
	UNION ALL
	SELECT 'template', template.id, version.snapshot->>'name',
		template.organization_id, template.archived_at IS NOT NULL,
		trim(node->>'nodeKey'), lower(trim(node->>'nodeType')), node->'config',
		nullif(trim(node->>'modelId'), ''),
		CASE jsonb_typeof(node->'toolIds') WHEN 'array' THEN node->'toolIds' ELSE '[]' END
	FROM agent_graph_templates template
	JOIN agent_graph_template_versions version ON version.id = template.current_version_id
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE jsonb_typeof(version.snapshot->'nodes')
			WHEN 'array' THEN version.snapshot->'nodes' ELSE '[]' END
	) node
),
edges AS (
	SELECT 'workflow' AS kind, agent_graph_id AS id, from_node FROM agent_graph_edges
	UNION ALL
	SELECT 'template', template.id, trim(edge->>'fromNode')
	FROM agent_graph_templates template
	JOIN agent_graph_template_versions version ON version.id = template.current_version_id
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE jsonb_typeof(version.snapshot->'edges')
			WHEN 'array' THEN version.snapshot->'edges' ELSE '[]' END
	) edge
),
members AS (
	SELECT kind, id, node_key AS supervisor, trim(member) AS node_key
	FROM nodes
	CROSS JOIN LATERAL jsonb_array_elements_text(
		CASE jsonb_typeof(config->'members')
			WHEN 'array' THEN config->'members' ELSE '[]' END
	) member
	WHERE node_type = 'supervisor'
),
workers AS (
	SELECT kind, id, node_key, config->'output_schema' AS output_schema,
		coalesce(config->'provider_strict_output' = 'true', false) AS strict
	FROM nodes WHERE node_type = 'worker'
),
-- Every schema inside an output_schema, with its path. "types" is a list also
-- when the schema names one type.
fields AS (
	SELECT kind, id, node_key, '' AS path, output_schema AS field, strict,
		true AS is_root, '["object"]'::jsonb AS types
	FROM workers WHERE jsonb_typeof(output_schema) <> 'null'
	UNION ALL
	SELECT parent.kind, parent.id, parent.node_key, child.path, child.field,
		child.strict, false,
		CASE jsonb_typeof(child.field->'type')
			WHEN 'array' THEN child.field->'type'
			WHEN 'string' THEN jsonb_build_array(child.field->'type')
			ELSE '[]' END
	FROM fields parent
	CROSS JOIN LATERAL (
		SELECT concat_ws('.', nullif(parent.path, ''), property.key) AS path,
			property.value AS field, parent.strict AND parent.types ? 'object' AS strict
		FROM jsonb_each(CASE jsonb_typeof(parent.field->'properties')
			WHEN 'object' THEN parent.field->'properties' ELSE '{}' END) property
		UNION ALL
		SELECT parent.path || '[]', parent.field->'items', parent.strict
		WHERE NOT parent.is_root AND jsonb_typeof(parent.field->'items') <> 'null'
	) child
),
problems AS (
	SELECT kind, id, node_key,
		format('output_schema "%s" is not an object', path) AS problem
	FROM fields WHERE jsonb_typeof(field) <> 'object'
	UNION ALL
	SELECT kind, id, node_key, CASE
		WHEN is_root AND keyword.key NOT IN
				('type', 'properties', 'required', 'additionalProperties')
			OR keyword.key NOT IN
				('type', 'properties', 'required', 'additionalProperties', 'enum',
				'items', 'minimum', 'maximum', 'exclusiveMinimum', 'pattern',
				'minLength', 'maxItems', 'uniqueItems')
			THEN format('output_schema "%s" uses the unsupported keyword "%s"', path, keyword.key)
		ELSE format('output_schema "%s" has an invalid "%s"', path, keyword.key) END
	FROM fields
	CROSS JOIN LATERAL jsonb_each(
		CASE jsonb_typeof(field) WHEN 'object' THEN field ELSE '{}' END
	) keyword
	CROSS JOIN LATERAL jsonb_typeof(keyword.value) value_type
	WHERE CASE
		WHEN is_root AND keyword.key NOT IN
			('type', 'properties', 'required', 'additionalProperties') THEN true
		WHEN keyword.key = 'type' THEN false
		WHEN keyword.key IN ('properties', 'items')
			THEN value_type NOT IN ('object', 'null')
		WHEN keyword.key IN ('additionalProperties', 'uniqueItems')
			THEN value_type NOT IN ('boolean', 'null')
		WHEN keyword.key IN ('minimum', 'maximum', 'exclusiveMinimum')
			THEN value_type NOT IN ('number', 'null')
		WHEN keyword.key IN ('minLength', 'maxItems') THEN CASE value_type
			WHEN 'null' THEN false
			WHEN 'number' THEN (keyword.value #>> '{}')::numeric % 1 <> 0
			ELSE true END
		WHEN keyword.key = 'pattern' THEN value_type NOT IN ('string', 'null')
		WHEN keyword.key IN ('required', 'enum') THEN CASE value_type
			WHEN 'null' THEN false
			WHEN 'array' THEN EXISTS (
				SELECT FROM jsonb_array_elements(keyword.value) item
				WHERE jsonb_typeof(item) <> 'string'
					AND NOT (keyword.key = 'enum' AND jsonb_typeof(item) = 'null'))
			ELSE true END
		ELSE true END
	UNION ALL
	SELECT kind, id, node_key, 'output_schema must declare type object'
	FROM fields
	WHERE is_root AND jsonb_typeof(field) = 'object'
		AND coalesce(field->'type', 'null') <> '"object"'
		AND (strict OR coalesce(field->'type', 'null') NOT IN ('null', '""'))
	UNION ALL
	SELECT kind, id, node_key, format('output_schema "%s" needs a type', path)
	FROM fields
	WHERE NOT is_root AND jsonb_typeof(field) = 'object' AND (
		NOT types ?| ARRAY['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']
		OR EXISTS (SELECT FROM jsonb_array_elements(types) item
			WHERE jsonb_typeof(item) <> 'string'))
	UNION ALL
	SELECT kind, id, node_key, 'provider_strict_output requires output_schema'
	FROM workers
	WHERE strict AND coalesce(jsonb_typeof(output_schema), 'null') = 'null'
	UNION ALL
	SELECT kind, id, node_key,
		format('strict output_schema "%s" must set additionalProperties to false', path)
	FROM fields
	WHERE strict AND types ? 'object' AND jsonb_typeof(field) = 'object'
		AND coalesce(field->'additionalProperties', 'null') <> 'false'
	UNION ALL
	SELECT kind, id, node_key,
		format('strict output_schema "%s" must require exactly its own fields', path)
	FROM fields
	CROSS JOIN LATERAL (SELECT
		CASE jsonb_typeof(field->'properties')
			WHEN 'object' THEN field->'properties' ELSE '{}' END AS properties,
		CASE jsonb_typeof(field->'required')
			WHEN 'array' THEN field->'required' ELSE '[]' END AS required
	) object
	WHERE strict AND types ? 'object' AND (
		EXISTS (SELECT FROM jsonb_object_keys(properties) name WHERE NOT required ? name)
		OR EXISTS (SELECT FROM jsonb_array_elements_text(required) name
			WHERE NOT properties ? name))
	UNION ALL
	SELECT kind, id, node_key,
		format('strict output_schema "%s" must define items', path)
	FROM fields
	WHERE strict AND NOT is_root AND types ? 'array'
		AND coalesce(jsonb_typeof(field->'items'), 'null') = 'null'
	UNION ALL
	SELECT kind, id, node_key, 'max_iterations must be 25 or less'
	FROM nodes
	WHERE CASE jsonb_typeof(config->'max_iterations')
		WHEN 'number' THEN (config->>'max_iterations')::numeric > 25 ELSE false END
	UNION ALL
	SELECT kind, id, node_key, format('is a member of several supervisors: %s',
		string_agg(DISTINCT supervisor, ', '))
	FROM members
	GROUP BY kind, id, node_key
	HAVING count(DISTINCT supervisor) > 1
	UNION ALL
	SELECT kind, id, node_key, 'leads nowhere'
	FROM nodes
	WHERE node_type NOT IN ('supervisor', 'condition')
		AND (kind, id, node_key) NOT IN (SELECT kind, id, node_key FROM members)
		AND NOT EXISTS (SELECT FROM edges WHERE edges.kind = nodes.kind
			AND edges.id = nodes.id AND edges.from_node = nodes.node_key)
	UNION ALL
	SELECT kind, id, node_key,
		format('output_schema "%s" has a pattern that Go does not support', path)
	FROM fields
	-- Without quoted text and escaped punctuation, every backslash starts an
	-- escape with a letter or a digit. In the groups, brackets are only text.
	CROSS JOIN LATERAL regexp_replace(field->>'pattern',
		'\\Q(?:(?!\\E).)*(?:\\E)?|\\[^[:alnum:]]', '_', 'g') escapes
	CROSS JOIN LATERAL regexp_replace(escapes,
		'\[\^?\]?(?:\[:\^?[a-z]+:\]|[^]])*\]', '_', 'g') groups
	WHERE NOT is_root AND jsonb_typeof(field) = 'object'
		AND jsonb_typeof(field->'pattern') = 'string'
		AND (escapes ~ '\\(?![dDsSwWbBAzafnrtvpP0]|[1-7][0-7]|x[[:xdigit:]]{2}|x\{[[:xdigit:]]+\})'
			OR groups ~ '\(\?(?!P?<\w+>|[imsU]*(?:-[imsU]+)?[:)])')
	UNION ALL
	SELECT kind, id, node_key, 'the model is not in the catalog or does not fit the node'
	FROM nodes
	WHERE kind = 'template' AND model_id IS NOT NULL AND NOT EXISTS (
		SELECT FROM models model WHERE model.id::text = nodes.model_id
			AND CASE WHEN node_type = 'decision'
				THEN (trim(model.config->>'decision_adapter'), upper(trim(model.provider))) IN (
					('openai_decisions', 'OPENAI'),
					('typesafe_systemone', 'TYPESAFE'),
					('google_decisions', 'GOOGLE'))
				ELSE upper(trim(model.provider)) IN ('OPENAI', 'ANTHROPIC', 'GOOGLE', 'OPENROUTER')
					AND lower(trim(coalesce(model.type, ''))) IN ('chat', '') END)
	UNION ALL
	SELECT kind, id, node_key, 'the tool is not in the catalog'
	FROM nodes
	CROSS JOIN LATERAL jsonb_array_elements_text(tool_ids) tool_id
	WHERE NOT EXISTS (SELECT FROM tools WHERE tools.id::text = trim(tool_id))
	UNION ALL
	SELECT 'template', template.id, NULL,
		format('state_schema "%s" must be append or overwrite', reducer.key)
	FROM agent_graph_templates template
	JOIN agent_graph_template_versions version ON version.id = template.current_version_id
	CROSS JOIN LATERAL jsonb_each(
		CASE jsonb_typeof(version.snapshot->'stateSchema')
			WHEN 'object' THEN version.snapshot->'stateSchema' ELSE '{}' END
	) reducer
	WHERE reducer.value NOT IN ('"append"', '"overwrite"')
)
SELECT DISTINCT problem.kind, problem.id, owner.name,
	organization.slug AS organization, owner.archived, problem.node_key,
	problem.problem
FROM problems problem
JOIN (SELECT DISTINCT kind, id, name, organization_id, archived FROM nodes) owner
	USING (kind, id)
LEFT JOIN organizations organization ON organization.id = owner.organization_id
ORDER BY problem.kind DESC, owner.name, problem.id, problem.node_key, problem.problem;
