# Performance Benchmarks: `phomber-mcp`

All numbers below were measured locally using `scripts/benchmark.mjs` against freshly generated **100% synthetic** PH0MBER workspaces. Fixture generation time is measured separately from tool latency.

## 1. Test Environment & Methodology

- **OS:** Windows 10 (`win32`, `10.0.19045`, `x64`)
- **CPU:** `Intel(R) Core(TM) i3-7100U CPU @ 2.40GHz` (4 logical cores)
- **Memory:** `3.9 GiB` total RAM
- **Node.js:** `v24.14.1`
- **Transport:** In-process `InMemoryTransport` (compiled `dist/`)
- **Privacy mode:** `standard`
- **Scan limits:** `list_reports` default `max_reports_inspected = 200`; `search_reports` default `max_reports_inspected = 50`
- **Procedure:** 2 warm-up runs per tool, then 10 measured runs (10 / 100 reports) or 5 measured runs (1,000 reports). Zero persistent caching.

## 2. Measured Results (After Phase 7 Optimization)

| Workspace Size | Init (ms) | `tools/list` (ms) | RSS (MiB) | Heap (MiB) | Fixture Gen (ms) |
| --- | --- | --- | --- | --- | --- |
| 10 reports | 62.63 | 46.99 | 100.5 | 32.4 | 18.2 |
| 100 reports | 6.82 | 44.22 | 123.2 | 49.8 | 173.1 |
| 1,000 reports | 2.55 | 21.19 | 140.3 | 46.1 | 1454.7 |

### Per-Tool Latency (`p50` / `p95` / `max` ms) & Response Size (UTF-8 bytes)

| Tool | 10 Reports | 100 Reports | 1,000 Reports | Response Bytes |
| --- | --- | --- | --- | --- |
| `list_reports` | 193.49 / 334.72 / 334.72 | 2157.55 / 2851.80 / 2851.80 | 5150.13 / 5388.56 / 5388.56 | 12,430 / 23,980 / 24,124 |
| `get_report` | 29.02 / 206.14 / 206.14 | 18.94 / 23.28 / 23.28 | 22.78 / 28.13 / 28.13 | 5,930 |
| `get_evidence` | 7.11 / 10.44 / 10.44 | 7.02 / 7.95 / 7.95 | 7.22 / 7.73 / 7.73 | 3,482 |
| `get_citations` | 7.39 / 11.72 / 11.72 | 7.77 / 8.86 / 8.86 | 7.63 / 7.98 / 7.98 | 4,644 |
| `search_reports` | 93.84 / 115.72 / 115.72 | 505.45 / 601.77 / 601.77 | 2352.84 / 2708.84 / 2708.84 | 3,410 / 10,266 / 10,270 |
| `compare_report_versions` | 14.79 / 18.57 / 18.57 | 13.37 / 15.30 / 15.30 | 15.34 / 16.72 / 16.72 | 3,274 |

## 3. Before vs. After Optimization (`listReportIds()` Single-Pass Parent Verification)

Reusing verified `reports/` and `deleted/` canonical paths **strictly within a single `listReportIds()` call** (zero cross-request caching; every report directory and leaf file is still verified freshly) delivered:

| Metric (`p50`) | Before | After | Change |
| --- | --- | --- | --- |
| `list_reports` (1,000 reports) | 9,704.38 ms | 5,150.13 ms | **−46.9% (1.88× faster)** |
| `search_reports` (1,000 reports) | 5,536.29 ms | 2,352.84 ms | **−57.5% (2.35× faster)** |
| `search_reports` (100 reports) | 835.22 ms | 505.45 ms | **−39.5% (1.65× faster)** |

## 4. Key Takeaways & Scaling Limits

- Single-report tools (`get_report`, `get_evidence`, `get_citations`, `compare_report_versions`) remain nearly constant (~7–23 ms `p50`) across 10–1,000 reports.
- `list_reports` and `search_reports` scale linearly with inspected reports and directory enumeration cost because `phomber-mcp` intentionally performs fresh read-only `lstat`/`realpath`/`O_RDONLY` validation on every request with zero persistent indexes or caches.
- On slow Windows NTFS hardware with 1,000+ reports, `list_reports` may approach the default `15,000 ms` request timeout if raised above default `max_reports_inspected = 200`; adjust `PHOMBER_MCP_REQUEST_TIMEOUT_MS` only when needed.
- Linux and macOS filesystem latencies have **not** been benchmarked yet.
