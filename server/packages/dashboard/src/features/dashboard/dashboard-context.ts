import { createContext, useContext } from "react";
import type { DashboardWorkflowLibraryController } from "@/features/dashboard/dashboard-page-controller.types";
import type { DashboardData } from "@/features/dashboard/types";
import type { DocumentsResponse } from "@/features/documents/types";
import type { RunsResponse } from "@/features/runs/types";

/**
 * The last answer of the lists for each organization. A section loads its own
 * list, and shows this one until it is there.
 */
export type LastLists = {
	documents: Map<string, DocumentsResponse>;
	runs: Map<string, RunsResponse>;
};

/** What the frame of the dashboard has for every section in it. */
export type DashboardContextValue = {
	dashboard: DashboardData;
	lastLists: LastLists;
	showArchived: boolean;
	/** Goes up when the person runs the same picture search again. */
	searchRun: number;
	library: DashboardWorkflowLibraryController;
};

export const DashboardContext = createContext<DashboardContextValue | null>(
	null,
);

export function useDashboard() {
	const value = useContext(DashboardContext);
	if (!value) throw new Error("A section needs the dashboard around it.");
	return value;
}
