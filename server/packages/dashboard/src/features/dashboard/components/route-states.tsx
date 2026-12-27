import {
	type ErrorComponentProps,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { MessagePage } from "@/components/message-page";
import { Button, buttonVariants } from "@/components/ui/button";
import { TopBar } from "@/features/dashboard/components/top-bar";

// What the router shows in place of a page.

function Frame({ children }: { children: ReactNode }) {
	return (
		<>
			<TopBar />
			<main className="px-4 pb-24">{children}</main>
		</>
	);
}

export function PageNotFound() {
	return (
		<Frame>
			<MessagePage
				title="Page not found"
				action={
					<Link to="/" className={buttonVariants()}>
						Go to the overview
					</Link>
				}
			>
				The address is wrong, or the page has moved.
			</MessagePage>
		</Frame>
	);
}

/** A part of the page broke. The top bar around it still works. */
export function SectionFailed({ reset }: ErrorComponentProps) {
	const router = useRouter();
	const [isTrying, setIsTrying] = useState(false);
	return (
		<MessagePage
			title="This page could not be loaded"
			action={
				<Button
					disabled={isTrying}
					onClick={() => {
						setIsTrying(true);
						void router.invalidate().finally(() => {
							setIsTrying(false);
							reset();
						});
					}}
				>
					{isTrying ? "Trying..." : "Try again"}
				</Button>
			}
		>
			<p role="alert">
				Arcnem Vision did not answer. Nothing you saved is lost.
			</p>
		</MessagePage>
	);
}
