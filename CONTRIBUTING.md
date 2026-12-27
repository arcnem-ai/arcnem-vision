# Contributing to Arcnem Vision

Thanks for your interest in contributing! Here's how to get started.

## Getting Started

1. Fork the repository
2. Clone your fork: `git clone https://github.com/<your-username>/arcnem-vision.git`
3. Create a branch: `git checkout -b my-feature`
4. Make your changes
5. Push and open a pull request

## Development Setup

```bash
bun install   # once, at the repository root: installs the pre-commit hook
tilt up
```

The hook runs Biome on the staged files under `server/` and stages what it fixes.

See [README.md](README.md) for setup and architecture. If you use AI coding agents, also read [AGENTS.md](AGENTS.md).

## Code Style

- **TypeScript:** Biome (tabs, double quotes). Run `bun run lint` and `bun run typecheck` from `server/`.
- **Go:** `gofmt`.

Please ensure your code passes linting before submitting a PR.

## Pull Requests

- Keep PRs focused on a single change.
- Write a clear description of what changed and why.
- Link any related issues.
- Run `scripts/check`, which runs what CI runs with a Postgres and a Redis of its own. While you work, `cd server && bun test` and `go test ./...` in the affected Go module are faster.
- Database-backed tests are skipped unless `TEST_DATABASE_URL` points at a disposable PostgreSQL database with pgvector (the TypeScript tests need the migrations applied first), and Redis-backed tests unless `TEST_REDIS_URL` points at a disposable Redis. CI runs both against fresh services.

## Reporting Issues

Open an issue on GitHub with:

- A clear title and description
- Steps to reproduce (if applicable)
- Expected vs. actual behavior
- Relevant logs or screenshots

Issue and PR templates are available in `.github/` to keep reports and reviews consistent.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
