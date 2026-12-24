## Summary

Briefly describe what changed and why.

## Checklist

- [ ] Changes stay strictly read-only (no write FS APIs, shell execution, or outbound network calls)
- [ ] Privacy boundaries preserved across both `standard` and `strict` modes
- [ ] Added or updated tests using **synthetic data only** (no real reports or credentials)
- [ ] Updated relevant documentation (`README.md`, `docs/`, `CHANGELOG.md`)
- [ ] No machine-specific paths, personal data, or secrets committed
- [ ] Ran `npm run check:release` locally (or documented why a step could not run)
