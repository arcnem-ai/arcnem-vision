import { createContext, useContext } from "react";
import type { DashboardWorkflowLibraryController } from "@/features/dashboard/dashboard-page-controller.types";
import type { DashboardData } from "@/features/dashboard/types";
import type { DocumentsResponse } from "@/features/documents/types";
import type { RunsResponse } from "@/features/runs/types";

/** What the frame of the dashboard loaded once, for every section in it. */
export type DashboardContextValue = {
	dashboard: DashboardData;
	/** Null when they could not be loaded. */
	documents: DocumentsResponse | null;
	runs: RunsResponse | null;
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
