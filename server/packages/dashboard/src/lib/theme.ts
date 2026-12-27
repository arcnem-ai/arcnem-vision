import { useSyncExternalStore } from "react";

export type ThemeChoice = "light" | "dark" | "system";

const STORAGE_KEY = "theme";

/**
 * Runs in the head, before anything is painted, so a reload never flashes the other
 * theme. After that it follows the system, the menu and other tabs.
 */
export const themeScript = `(() => {
	const system = matchMedia("(prefers-color-scheme: dark)");
	const apply = () => {
		let choice = null;
		try { choice = localStorage.getItem("${STORAGE_KEY}"); } catch {}
		if (choice !== "light" && choice !== "dark") choice = system.matches ? "dark" : "light";
		document.documentElement.dataset.theme = choice;
	};
	apply();
	system.addEventListener("change", apply);
	addEventListener("storage", apply);
})()`;

function readChoice(): ThemeChoice {
	const choice = localStorage.getItem(STORAGE_KEY);
	return choice === "light" || choice === "dark" ? choice : "system";
}

export function chooseTheme(choice: ThemeChoice) {
	if (choice === "system") localStorage.removeItem(STORAGE_KEY);
	else localStorage.setItem(STORAGE_KEY, choice);
	// The browser tells only the other tabs.
	window.dispatchEvent(new Event("storage"));
}

function subscribe(onChange: () => void) {
	window.addEventListener("storage", onChange);
	return () => window.removeEventListener("storage", onChange);
}

export function useThemeChoice() {
	return useSyncExternalStore(subscribe, readChoice, () => "system" as const);
}
