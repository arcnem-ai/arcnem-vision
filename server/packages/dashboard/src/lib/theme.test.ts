import { afterAll, beforeEach, expect, test } from "bun:test";
import { chooseTheme, themeScript } from "./theme";

const stored = new Map<string, string>();
const fakes = {
	window: new EventTarget(),
	localStorage: {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => void stored.set(key, value),
		removeItem: (key: string) => void stored.delete(key),
	},
};
const previous = Object.entries(fakes).map(([name, value]) => {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { value, configurable: true });
	return [name, descriptor] as const;
});
// The tests of all packages share one process.
afterAll(() => {
	for (const [name, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
});

const system = Object.assign(new EventTarget(), { matches: false });
const root = { dataset: {} as { theme?: string } };
new Function("matchMedia", "document", "addEventListener", themeScript)(
	() => system,
	{ documentElement: root },
	fakes.window.addEventListener.bind(fakes.window),
);

function changeSystem(isDark: boolean) {
	system.matches = isDark;
	system.dispatchEvent(new Event("change"));
}

beforeEach(() => {
	stored.clear();
	changeSystem(false);
});

test("without a choice the theme is the one of the system", () => {
	expect(root.dataset.theme).toBe("light");
	changeSystem(true);
	expect(root.dataset.theme).toBe("dark");
});

test("a choice applies at once, outlives a change of the system, and can go back", () => {
	chooseTheme("dark");
	expect(root.dataset.theme).toBe("dark");
	changeSystem(true);
	chooseTheme("light");
	expect(root.dataset.theme).toBe("light");
	changeSystem(true);
	expect(root.dataset.theme).toBe("light");
	expect(stored.get("theme")).toBe("light");
	chooseTheme("system");
	expect(root.dataset.theme).toBe("dark");
	expect(stored.size).toBe(0);
});
