# tui documentation

The documentation site for `tui`. Author the pages in `content/docs`; the same content feeds Geistdocs, search, Markdown responses, and WebMCP.

## Dependency policy

The site uses the Vercel Labs Geistdocs template with Next.js. Packages are pinned in `package.json` and installed with pnpm from the repository root. `pnpm-workspace.yaml` includes `apps/*` and `packages/*`.

## Response handling

Documentation responses use private, no-store caching, with `Vary` covering representation-detection headers. `/en` redirects permanently to the unprefixed URL without setting a locale cookie.

## Verification

From the repository root:

```bash
pnpm --filter @tui/docs build
pnpm --filter @tui/docs typecheck
pnpm --filter @tui/docs test
```

Run `pnpm --filter @tui/docs test:routes` after a production build to check the Markdown, search, and MCP routes. For a normal production build, leave `VERCEL_ENV` unset or set it to `production`.
