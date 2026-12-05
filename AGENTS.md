# tui-sdk

TUI SDK is a TypeScript library for terminal interfaces, built to compile with scriptc: `tui` holds the terminal, keys, text, cells and renderer.

## Rules

- **Zero runtime dependencies** in shipped packages.
- **Same behavior under Node and scriptc.** `pnpm coverage` must stay fully static (`scriptc coverage --fail-on dynamic`). Use only what scriptc's Node types declare.
- **Hot paths allocate nothing** once the app is running: drawing, diffing and key reading. Measure with `pnpm bench` before and after a change that touches them, and say what you measured.
- **Every text loop consumes input.** A character wider than the room goes alone; nesting is capped. Hostile input gets a test.
- **Code:** no semicolons, double quotes, braces on every body, no return type annotations, named exports listed at the end of each file, and rare comments. Every public export has JSDoc with `@stable` or `@experimental`.
- **Commits** are conventional, with a lowercase subject.

## Commands

- `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm format`, `pnpm coverage`, and `pnpm build:examples`: coverage can pass where a native build fails
- `pnpm bench` for frames, `node benchmarks/start.ts` for start time (after `pnpm build:hello`)
- `pnpm generate:width <ucd dir>` rebuilds the width tables from the Unicode Character Database

## Releasing

Releases are manual, single-PR affairs. The maintainer controls the changelog voice and format.

To prepare a release:

1. Create a branch (e.g. `prepare-v0.2.0`)
2. Bump the version in `packages/tui/package.json`
3. Write the changelog entry in `CHANGELOG.md`, wrapped in `<!-- release:start -->` and `<!-- release:end -->` markers
4. Remove the `<!-- release:start -->` and `<!-- release:end -->` markers from the previous release entry (only the latest release should have markers)
5. Add a matching entry to `apps/docs/content/docs/changelog.mdx`
6. Open a PR and merge to `main`

CI compares the version in `packages/tui/package.json` to what's on npm. If it's newer, it publishes with npm's trusted publishing and creates the GitHub release; the release body is the content between the markers. npm already has `tui` 0.1.0 and 1.0.0 from before this repository, so the first release is 0.2.0 or later, and 1.0.0 can't be used.

## Skills

- `technical-writer` in `.agents/skills`: use it when you write or edit the README, the docs site in `apps/docs`, or JSDoc.
