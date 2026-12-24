# Contributing to `phomber-mcp`

Thank you for helping improve `phomber-mcp`.

## Development Setup

- **Node.js:** `>=22.18.0` on Node 22 or `>=24.0.0` (dev tooling requirement; production runtime floor is `>=22.12.0`).
- **Install & verify:**
  ```sh
  npm ci
  npm run check
  ```
- Keep changes minimal, strictly typed, native ESM, and free of new runtime dependencies unless justified.

## Synthetic Data Rule

**Never** commit, attach, or test against real PH0MBER investigations, personal data, credentials, API keys, or machine-specific local paths. Always use fictional fixtures and reserved domains (`example.com`, `example.org`, `example.invalid`).

## Quality Gates

Before opening a pull request, run:

```sh
npm run check:release
npm audit
npm audit --omit=dev
```

All PRs should preserve:

- Strictly read-only workspace access (zero write APIs, zero shell execution, zero outbound network calls).
- Pure `stdout` (diagnostic logs on `stderr` only).
- Coverage thresholds in `vitest.config.ts`.
- Consistent privacy behavior across `standard` and `strict` modes.
- Up-to-date documentation when tool contracts, configuration, or compatibility change.

## Pull Request Process

1. Keep each PR focused on one change or defect fix.
2. Add regression tests for behavioral changes and bug fixes.
3. Update relevant docs under `docs/` and [CHANGELOG.md](CHANGELOG.md) when user-visible behavior changes.
4. Complete the checklist in `.github/PULL_REQUEST_TEMPLATE.md`.

## License

By contributing, you agree that your contributions will be licensed under the repository's [MIT License](LICENSE).
