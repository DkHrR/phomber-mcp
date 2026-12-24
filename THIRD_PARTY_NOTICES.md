# Third-Party Notices

This package (`phomber-mcp`) is distributed under the [MIT License](LICENSE).

## Upstream Specification & Derived Logic — PH0MBER Gen2

- **Project:** PH0MBER (`phomber` `0.0.2`, Gen2 TypeScript/Node.js)
- **Repository:** https://github.com/s41r4j/phomber
- **Pinned Reference Commit:** `94ffbeb72d2efaefc476fe7f13d167f981d26a1b`
- **License:** MIT License
- **Relationship:** Independent, unofficial companion MCP server. Not affiliated with, endorsed by, or maintained by the upstream PH0MBER project.

`phomber-mcp` does **not** vendor or install the upstream `phomber` npm package. However, to preserve exact compatibility with persisted PH0MBER Gen2 workspaces, schemas, and content-addressed hashes, the following modules implement clean-room equivalents or closely mirror algorithms, identifier patterns, and trust semantics verified from upstream `s41r4j/phomber`:

| Local Module                                     | Upstream Reference (`s41r4j/phomber`)                                                                                                        | Notes                                                                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/integrity.ts`                        | `src/core/trust.ts`                                                                                                                          | Iterative equivalent of `canonicalJSON`, `contentHash`, and `findingFingerprint` (SHA-256 over UTF-16 code-unit sorted keys) |
| `src/domain/trust.ts`                            | `src/core/trust.ts`, `src/core/publications.ts`                                                                                              | Mirrors `assessFinding()` trust classification and conservative Crossref publication attribution guard                       |
| `src/domain/schemas/`                            | `schemas/investigation.schema.json`, `schemas/subject.schema.json`, `schemas/article.schema.json`, `src/core/schema.ts`, `src/core/types.ts` | Zod v4 validation schemas and `validPartialDate()` calendar validation equivalent                                            |
| `src/workspace/path-containment.ts`              | `src/workspace/index.ts`                                                                                                                     | Report ID (`^[a-z0-9][a-z0-9-]{5,100}$`), SHA-256 hash format, and workspace path layout                                     |
| `src/config/workspace.ts`                        | `src/workspace/index.ts`                                                                                                                     | `PHOMBER_HOME` and default `.phomber` workspace directory conventions                                                        |
| `src/domain/citations-service.ts`                | `src/core/article.ts`, `src/core/publications.ts`                                                                                            | Attribution quarantine and footnote/evidence linkage semantics                                                               |
| `tests/fixtures/upstream-reference-vectors.json` | `src/core/trust.ts`                                                                                                                          | Independent synthetic reference vectors generated from upstream commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b`            |

### Verbatim Upstream License Notice (`s41r4j/phomber` — Gen2)

```text
MIT License

Copyright (c) 2026 s41r4j

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Legacy Upstream Python Archive (Not Used)

Historical Python versions of PH0MBER are archived separately upstream under their original terms, including GPLv3. `phomber-mcp` contains **no** code derived from, copied from, or invoking the legacy Python implementation.

## Runtime npm Dependencies

`phomber-mcp` declares two runtime dependencies installed by npm under their own upstream license files (not bundled in this tarball):

- `@modelcontextprotocol/server` (`^2.6.0`) — see its installed `LICENSE` file in `node_modules/@modelcontextprotocol/server`.
- `zod` (`^4.6.7`) — see its installed `LICENSE` file in `node_modules/zod`.
