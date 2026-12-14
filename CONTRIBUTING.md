# Contributing

## Setup

```sh
pnpm install
./scripts/task check
```

## Task commands

Run checks through `./scripts/task`:

- `./scripts/task fmt` — format `packages/` and `scripts/` with Biome
- `./scripts/task fmt:check` — verify formatting
- `./scripts/task lint` — run Biome lint with warnings denied
- `./scripts/task build` — compile ESM and `.d.ts` output for all packages
- `./scripts/task typecheck` — run `tsc --noEmit` across all packages
- `./scripts/task test` — run the full Vitest suite
- `./scripts/task pack:check` — verify every package export and `pnpm pack --dry-run`
- `./scripts/task check` — run the full CI gate

## Pull requests

- Keep changes scoped to one package or one logical change.
- Add a Vitest test for every bug fix and new public API.
- Preserve zero-dependency guarantees on `@opentex/bibtex`, `@opentex/tikz`, and `@opentex/config`.
- Use Conventional Commits (`feat(tikz): ...`, `fix(bibtex): ...`).
