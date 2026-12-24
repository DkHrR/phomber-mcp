import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPhomberAdapter, type PhomberDataAdapter } from "../../src/adapters/index.js";
import { canonicalJSON, contentHash } from "../../src/domain/integrity.js";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import { createWorkspaceReader } from "../../src/workspace/index.js";
import {
  OTHER_REPORT_ID,
  SYNTHETIC_SNAPSHOT_HASH,
  SYNTHETIC_SNAPSHOT_PAYLOAD,
  VALID_REPORT_ID,
  makeFullInvestigation,
  makeMinimalInvestigation,
} from "../fixtures/domain-fixtures.js";
import { buildWorkspaceManifest } from "../fixtures/workspace-fixture.js";

describe("PhomberDataAdapter (end-to-end validated read-only pipeline)", () => {
  let baseDir: string;
  let workspaceRoot: string;
  let adapter: PhomberDataAdapter;
  let validRevisionHash: string;
  let corruptedRevisionHash: string;
  let corruptedSnapshotHash: string;
  let mismatchedIdReportDir: string;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), "phomber-mcp-adapter-"));
    workspaceRoot = path.join(baseDir, "ws");

    const reportDir = path.join(workspaceRoot, "reports", VALID_REPORT_ID);
    await mkdir(path.join(reportDir, "revisions"), { recursive: true });
    await mkdir(path.join(reportDir, "snapshots"), { recursive: true });

    const fullInvestigation = makeFullInvestigation(VALID_REPORT_ID);
    await writeFile(
      path.join(reportDir, "investigation.json"),
      JSON.stringify(fullInvestigation, null, 2),
      "utf8",
    );

    const revisionDoc = makeMinimalInvestigation(VALID_REPORT_ID);
    validRevisionHash = contentHash(revisionDoc);
    await writeFile(
      path.join(reportDir, "revisions", `${validRevisionHash}.json`),
      canonicalJSON(revisionDoc) + "\n",
      "utf8",
    );

    // Corrupted revision whose file content no longer matches its filename SHA-256.
    corruptedRevisionHash = "d".repeat(64);
    await writeFile(
      path.join(reportDir, "revisions", `${corruptedRevisionHash}.json`),
      JSON.stringify({ ...revisionDoc, summary: "tampered content" }),
      "utf8",
    );

    // Valid snapshot verified against independent upstream reference vector hash.
    await writeFile(
      path.join(reportDir, "snapshots", `${SYNTHETIC_SNAPSHOT_HASH}.json`),
      canonicalJSON(SYNTHETIC_SNAPSHOT_PAYLOAD) + "\n",
      "utf8",
    );

    // Corrupted snapshot.
    corruptedSnapshotHash = "e".repeat(64);
    await writeFile(
      path.join(reportDir, "snapshots", `${corruptedSnapshotHash}.json`),
      JSON.stringify({ content: "tampered snapshot" }),
      "utf8",
    );

    // Report with valid JSON whose internal ID mismatches directory name.
    mismatchedIdReportDir = path.join(workspaceRoot, "reports", OTHER_REPORT_ID);
    await mkdir(mismatchedIdReportDir, { recursive: true });
    await writeFile(
      path.join(mismatchedIdReportDir, "investigation.json"),
      JSON.stringify(makeMinimalInvestigation(VALID_REPORT_ID)),
      "utf8",
    );

    // Forbidden credential dummy file must remain untouched.
    await writeFile(
      path.join(workspaceRoot, "credentials.json"),
      JSON.stringify({ deepseek: "DUMMY_KEY_NEVER_READ" }),
      "utf8",
    );

    const reader = createWorkspaceReader({ workspaceRoot });
    adapter = createPhomberAdapter(reader);
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it("returns typed, deeply frozen investigations, revisions, and snapshots without modifying disk", async () => {
    const before = await buildWorkspaceManifest(workspaceRoot);

    const ids = await adapter.listReportIds();
    expect(ids).toEqual([VALID_REPORT_ID, OTHER_REPORT_ID]);
    expect(Object.isFrozen(ids)).toBe(true);

    const investigation = await adapter.getInvestigation(VALID_REPORT_ID);
    expect(investigation.reportId).toBe(VALID_REPORT_ID);
    expect(investigation.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(investigation.document.id).toBe(VALID_REPORT_ID);
    expect(Object.isFrozen(investigation)).toBe(true);
    expect(Object.isFrozen(investigation.document)).toBe(true);
    expect(Object.isFrozen(investigation.document.findings)).toBe(true);

    const revision = await adapter.getRevision(VALID_REPORT_ID, validRevisionHash);
    expect(revision.revisionHash).toBe(validRevisionHash);
    expect(revision.document.id).toBe(VALID_REPORT_ID);
    expect(Object.isFrozen(revision.document)).toBe(true);

    const snapshot = await adapter.getSnapshot(VALID_REPORT_ID, SYNTHETIC_SNAPSHOT_HASH);
    expect(snapshot.snapshotHash).toBe(SYNTHETIC_SNAPSHOT_HASH);
    expect(snapshot.payload).toEqual(SYNTHETIC_SNAPSHOT_PAYLOAD);
    expect(Object.isFrozen(snapshot.payload)).toBe(true);

    const after = await buildWorkspaceManifest(workspaceRoot);
    expect(after).toEqual(before);
  });

  it("rejects corrupted revisions and snapshots with INTEGRITY_MISMATCH", async () => {
    await expect(adapter.getRevision(VALID_REPORT_ID, corruptedRevisionHash)).rejects.toSatisfy(
      (error: unknown) => {
        return (
          error instanceof WorkspaceError &&
          error.code === "INTEGRITY_MISMATCH" &&
          !error.message.includes("tampered")
        );
      },
    );

    await expect(adapter.getSnapshot(VALID_REPORT_ID, corruptedSnapshotHash)).rejects.toMatchObject(
      { code: "INTEGRITY_MISMATCH" },
    );
  });

  it("rejects mismatched document IDs and preserves Phase 3A containment protections", async () => {
    await expect(adapter.getInvestigation(OTHER_REPORT_ID)).rejects.toMatchObject({
      code: "REPORT_ID_MISMATCH",
    });
    await expect(adapter.getInvestigation("../credentials.json")).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });
  });

  it("rejects overly complex documents via configured complexity limits before validation", async () => {
    const strictAdapter = createPhomberAdapter(createWorkspaceReader({ workspaceRoot }), {
      complexityLimits: { maxDepth: 2 },
    });
    await expect(strictAdapter.getInvestigation(VALID_REPORT_ID)).rejects.toMatchObject({
      code: "DOCUMENT_TOO_COMPLEX",
    });
  });

  it("rejects non-object investigation documents and handles snapshots with __proto__ keys", async () => {
    const nonObjectReportId = "non-object-case-0000000000000000";
    const dir = path.join(workspaceRoot, "reports", nonObjectReportId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "investigation.json"), "[1,2,3]", "utf8");

    await expect(adapter.getInvestigation(nonObjectReportId)).rejects.toMatchObject({
      code: "INVALID_DOCUMENT_STRUCTURE",
    });

    const protoRaw: unknown = JSON.parse('{"__proto__":{"safe":true},"ok":1}');
    const protoHash = contentHash(protoRaw);
    await writeFile(
      path.join(workspaceRoot, "reports", VALID_REPORT_ID, "snapshots", `${protoHash}.json`),
      canonicalJSON(protoRaw) + "\n",
      "utf8",
    );

    const snapshot = await adapter.getSnapshot(VALID_REPORT_ID, protoHash);
    expect(snapshot.snapshotHash).toBe(protoHash);
    expect(Object.isFrozen(snapshot.payload)).toBe(true);
    expect(({} as Record<string, unknown>)["safe"]).toBeUndefined();

    // Upstream preserveSource() permits primitive JSON snapshots as well.
    const primitiveRaw = "synthetic-primitive-snapshot";
    const primitiveHash = contentHash(primitiveRaw);
    await writeFile(
      path.join(workspaceRoot, "reports", VALID_REPORT_ID, "snapshots", `${primitiveHash}.json`),
      canonicalJSON(primitiveRaw) + "\n",
      "utf8",
    );
    const primitiveSnapshot = await adapter.getSnapshot(VALID_REPORT_ID, primitiveHash);
    expect(primitiveSnapshot.payload).toBe(primitiveRaw);
  });
});
