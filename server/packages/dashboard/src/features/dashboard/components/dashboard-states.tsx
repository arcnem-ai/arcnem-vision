import { useLocation, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PageHead } from "@/components/page-head";
import { FailedNotice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { dashboardSections } from "@/features/dashboard/dashboard-navigation";
import { PictureGridLoading } from "@/features/documents/components/picture-tile";
import { RunsLoading } from "@/features/runs/components/runs-panel";
import { TopBar } from "./top-bar";

export const mainClassName =
	"mx-auto max-w-360 px-4 pt-5 pb-24 sm:px-6 sm:pt-7 lg:px-10";

function useSection() {
	const { pathname } = useLocation();
	return (
		dashboardSections.find(({ to }) => to === pathname) ??
		dashboardSections.find(({ to }) => to !== "/" && pathname.startsWith(to)) ??
		dashboardSections[0]
	);
}

function Frame({ children }: { children: ReactNode }) {
	return (
		<>
			<TopBar showSections />
			<main className={mainClassName}>
				<PageHead title={useSection().label} />
				{children}
			</main>
		</>
	);
}

function RowsLoading() {
	return (
		<div aria-busy="true" className="border-t">
			<span className="sr-only" role="status">
				Loading
			</span>
			{["a", "b", "c", "d", "e", "f"].map((key) => (
				<div key={key} className="space-y-2 border-b py-3.5">
					<Skeleton className="h-4 w-48" />
					<Skeleton className="h-3.5 w-full max-w-xl" />
				</div>
			))}
		</div>
	);
}

/** The frame with the shape of its section, until the dashboard is loaded. */
export function DashboardLoading() {
	const { to } = useSection();
	return (
		<Frame>
			{to === "/" || to === "/pictures" ? (
				<PictureGridLoading />
			) : to === "/runs" ? (
				<RunsLoading />
			) : (
				<RowsLoading />
			)}
		</Frame>
	);
}

export function DashboardFailed() {
	const router = useRouter();
	const { label } = useSection();
	return (
		<Frame>
			<FailedNotice onTryAgain={() => router.invalidate()}>
				{label} could not be loaded.
			</FailedNotice>
		</Frame>
	);
}
