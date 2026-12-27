// The seed empties the database before it fills it, so it runs only against a
// database of this machine unless the caller says that it may lose another one.
export const SEED_ALLOW_REMOTE_DATABASE = "SEED_ALLOW_REMOTE_DATABASE";

const LOCAL_HOSTS = new Set([
	"localhost",
	"127.0.0.1",
	"[::1]",
	"::1",
	// The host of this machine, seen from a container (.env.docker.example).
	"host.docker.internal",
]);

// The host that pg connects to: a `host` parameter wins over the address, and
// without either it reads PGHOST.
function databaseHost(databaseURL: string, pgHost: string | undefined) {
	let url: URL;
	try {
		url = new URL(databaseURL);
	} catch {
		return null;
	}
	return (
		url.searchParams.getAll("host").at(-1) ||
		url.hostname ||
		pgHost ||
		"localhost"
	).toLowerCase();
}

export function assertSeedTargetAllowed(
	databaseURL: string,
	env: Record<string, string | undefined> = process.env,
) {
	if (env[SEED_ALLOW_REMOTE_DATABASE] === "true") return;

	const host = databaseHost(databaseURL, env.PGHOST);
	// A path is a Unix socket.
	if (host !== null && (LOCAL_HOSTS.has(host) || host.startsWith("/"))) return;

	throw new Error(
		`The seed empties its database, and ${host === null ? "DATABASE_URL cannot be read" : `"${host}" is not a local host`}. Set ${SEED_ALLOW_REMOTE_DATABASE}=true if that database may be emptied.`,
	);
}
