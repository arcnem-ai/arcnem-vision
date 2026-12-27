import {
	Bot,
	CircleDotDashed,
	GitBranch,
	ListChecks,
	Network,
	Wrench,
} from "lucide-react";

const nodeTypeIcons = {
	worker: Bot,
	supervisor: Network,
	condition: GitBranch,
	tool: Wrench,
	decision: ListChecks,
};

/** Each node type has its own icon, the same in the library and the editor. */
export function NodeTypeIcon({
	nodeType,
	className,
}: {
	nodeType: string;
	className?: string;
}) {
	const Icon = Object.hasOwn(nodeTypeIcons, nodeType)
		? nodeTypeIcons[nodeType as keyof typeof nodeTypeIcons]
		: CircleDotDashed;
	return <Icon aria-hidden="true" className={className} />;
}
