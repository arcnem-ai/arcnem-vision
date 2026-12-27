import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
	MenuTrigger,
} from "@/components/ui/menu";
import { switchActiveOrganization } from "@/features/dashboard/server-fns";
import type { DashboardData } from "@/features/dashboard/types";
import { signOut } from "@/lib/auth-client";
import { chooseTheme, type ThemeChoice, useThemeChoice } from "@/lib/theme";
import { errorMessage } from "@/lib/utils";

const themes = [
	{ value: "light", name: "Light", Icon: Sun },
	{ value: "dark", name: "Dark", Icon: Moon },
	{ value: "system", name: "Match system", Icon: Monitor },
] as const;

function displayName(name: string | null, email: string | null) {
	return name?.trim() || email?.split("@")[0] || email || "Signed-in user";
}

function initials(name: string) {
	const words = name.split(/[\s._-]+/).filter(Boolean);
	const letters =
		words.length > 1 ? [words[0], words[words.length - 1]] : words;
	return letters
		.map((word) => [...(word ?? "")][0] ?? "")
		.join("")
		.toUpperCase();
}

/** Who is signed in, which organization is shown, the theme, and the way out. */
export function AccountMenu({
	auth,
	organizations,
	currentOrganizationId,
}: Pick<DashboardData, "auth" | "organizations"> & {
	currentOrganizationId: string | null;
}) {
	const router = useRouter();
	const switchOrganizationFn = useServerFn(switchActiveOrganization);
	const [busy, setBusy] = useState(false);
	const theme = useThemeChoice();
	const name = displayName(auth.userName, auth.userEmail);

	const change = async (action: () => Promise<unknown>, failure: string) => {
		setBusy(true);
		try {
			await action();
			await router.invalidate();
		} catch (error) {
			toast.error(errorMessage(error, failure));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Menu>
			<MenuTrigger
				aria-label={`Account and organization, ${name}`}
				className="relative ml-4 grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-secondary-foreground before:absolute before:-inset-2 hover:text-foreground"
			>
				{initials(name)}
			</MenuTrigger>
			<MenuContent>
				<MenuLabel>
					<p className="truncate font-medium text-foreground">{name}</p>
					<p className="truncate">{auth.userEmail}</p>
					{auth.source === "fallback" ? <p>Local debug session</p> : null}
				</MenuLabel>
				<MenuSeparator />
				<MenuLabel>Organization</MenuLabel>
				{organizations.length === 0 ? (
					<p className="px-2 pb-1.5 text-sm">None yet</p>
				) : (
					<MenuRadioGroup
						value={currentOrganizationId ?? ""}
						onValueChange={(organizationId) => {
							if (organizationId === currentOrganizationId) return;
							void change(
								() => switchOrganizationFn({ data: { organizationId } }),
								"Could not switch organizations. Please try again.",
							);
						}}
					>
						{organizations.map((organization) => (
							<MenuRadioItem
								key={organization.id}
								value={organization.id}
								disabled={busy}
							>
								{organization.name}{" "}
								<span className="text-muted-foreground">
									{organization.role}
								</span>
							</MenuRadioItem>
						))}
					</MenuRadioGroup>
				)}
				<MenuSeparator />
				<MenuLabel>Theme</MenuLabel>
				<MenuRadioGroup
					value={theme}
					onValueChange={(value) => chooseTheme(value as ThemeChoice)}
				>
					{themes.map(({ value, name, Icon }) => (
						<MenuRadioItem
							key={value}
							value={value}
							// The menu stays open, so the themes can be compared.
							onSelect={(event) => event.preventDefault()}
						>
							<span className="flex items-center gap-2">
								<Icon className="text-muted-foreground" />
								{name}
							</span>
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
				{auth.source === "fallback" ? null : (
					<>
						<MenuSeparator />
						<MenuItem
							disabled={busy}
							onSelect={() =>
								void change(async () => {
									const { error } = await signOut();
									if (error) throw error;
								}, "Could not sign out cleanly. Try again.")
							}
						>
							<LogOut />
							Sign out
						</MenuItem>
					</>
				)}
			</MenuContent>
		</Menu>
	);
}
