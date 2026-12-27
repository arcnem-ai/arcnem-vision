// src/routes/__root.tsx
/// <reference types="vite/client" />
import {
	createRootRoute,
	HeadContent,
	Link,
	Outlet,
	Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Toaster } from "@/components/ui/sonner";
import { TopBar } from "@/features/dashboard/components/top-bar";
import appCss from "../../styles.css?url";

export const Route = createRootRoute({
	head: () => ({
		meta: [
			{
				charSet: "utf-8",
			},
			{
				name: "viewport",
				content: "width=device-width, initial-scale=1",
			},
			{
				title: "Arcnem Vision",
			},
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", type: "image/svg+xml", href: "/arcnem-logo.svg" },
		],
	}),
	component: RootComponent,
	notFoundComponent: NotFoundComponent,
});

function NotFoundComponent() {
	return (
		<>
			<TopBar />
			<main className="mx-auto max-w-sm px-4 pt-12">
				<h1 className="text-xl font-semibold">Page not found</h1>
				<p className="mt-2 text-secondary-foreground">
					The page does not exist or has moved.
				</p>
				<Link
					to="/"
					className="mt-6 inline-block font-medium underline underline-offset-4"
				>
					Go to the overview
				</Link>
			</main>
		</>
	);
}

function RootComponent() {
	return (
		<RootDocument>
			<Outlet />
		</RootDocument>
	);
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body>
				{children}
				<Toaster />
				<Scripts />
			</body>
		</html>
	);
}
