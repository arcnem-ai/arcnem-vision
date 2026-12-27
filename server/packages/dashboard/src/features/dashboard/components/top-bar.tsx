import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { dashboardSections } from "@/features/dashboard/dashboard-navigation";

/** Only the logo and the name until somebody is signed in. */
export function TopBar({
	showSections = false,
	children,
}: {
	showSections?: boolean;
	children?: ReactNode;
}) {
	return (
		<header className="border-b">
			<div className="mx-auto flex max-w-360 flex-wrap items-center px-4 sm:px-6 lg:flex-nowrap lg:px-10">
				<Link
					to="/"
					aria-label="Arcnem Vision"
					className="mr-4 flex h-14 items-center gap-2.5 font-semibold lg:w-38.5"
				>
					<Logo />
					<span className={showSections ? "hidden sm:inline" : undefined}>
						Arcnem Vision
					</span>
				</Link>
				{showSections ? (
					<nav
						aria-label="Sections"
						className="order-last flex w-full justify-between sm:justify-start sm:gap-7 lg:order-none lg:w-auto"
					>
						{dashboardSections.map((section) => (
							<Link
								key={section.to}
								to={section.to}
								search={(previous) => ({
									showArchived: previous.showArchived,
								})}
								activeOptions={{
									exact: section.to === "/",
									includeSearch: false,
								}}
								className="relative flex h-10 items-center text-muted-foreground transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:after:bg-here lg:h-14"
							>
								{section.label}
							</Link>
						))}
					</nav>
				) : null}
				<div className="ml-auto flex min-w-0 flex-1 items-center justify-end">
					{children}
				</div>
			</div>
		</header>
	);
}
