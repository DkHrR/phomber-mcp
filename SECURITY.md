# Security Policy

## Reporting a Vulnerability

Please **do not** open public issues for security vulnerabilities, credential leaks, path-traversal bypasses, or privacy boundary escapes.

Report vulnerabilities privately through GitHub Private Vulnerability Reporting:

- **https://github.com/DkHrR/phomber-mcp/security/advisories/new**

Include:

- A concise description of the vulnerability and affected module.
- Minimal **synthetic** reproduction steps (never include real PH0MBER reports, personal data, or credentials).
- Operating system, Node.js version, and active `PHOMBER_MCP_PRIVACY_MODE`.

## Scope & Supported Version

- Only the current unreleased development line (`0.1.0`) is maintained.
- Detailed threat model, filesystem containment limits, and privacy trade-offs are documented in [docs/SECURITY.md](docs/SECURITY.md) and [docs/PRIVACY.md](docs/PRIVACY.md).

## Known Design Boundaries

- A local STDIO MCP server cannot guarantee that a connected external AI host processes returned data locally.
- Heuristic regex masking is defense-in-depth and cannot guarantee 100% PII removal from unstructured prose.
- Content framing cannot guarantee immunity to indirect prompt injection.
- Portable Node.js filesystem APIs cannot eliminate every concurrent local TOCTOU race against a malicious process running as the same OS user.
