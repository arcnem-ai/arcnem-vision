import "zod/compile";

import { createRouter } from "@tanstack/react-router";
import { SectionFailed } from "@/features/dashboard/components/route-states";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
	const router = createRouter({
		routeTree,
		scrollRestoration: true,
		defaultErrorComponent: SectionFailed,
	});

	return router;
}
