import referenceVectors from "./upstream-reference-vectors.json" with { type: "json" };

export const VALID_REPORT_ID = "avery-example-00000000-0000-4000-8000-000000000001";
export const OTHER_REPORT_ID = "jordan-sample-00000000-0000-4000-8000-000000000002";

export const SYNTHETIC_SOURCE_ID = "fedcba9876543210";
export const SYNTHETIC_FINDING_ID = "0123456789abcdef";
export const SYNTHETIC_EVIDENCE_ID = "1111222233334444";

export const SYNTHETIC_SNAPSHOT_HASH = referenceVectors.vectors.snapshotPayload.expected_sha256;
export const SYNTHETIC_SNAPSHOT_PAYLOAD = referenceVectors.vectors.snapshotPayload.input;
export const SYNTHETIC_FINDING_FINGERPRINT =
  referenceVectors.vectors.findingFingerprint.expected_sha256;

export function makeMinimalInvestigation(id: string = VALID_REPORT_ID): Record<string, unknown> {
  return {
    schema_version: "1.0",
    id,
    created_at: "2026-11-18T09:00:00.000Z",
    updated_at: "2026-11-18T09:05:00.000Z",
    status: "complete",
    input: {
      schema_version: "1.0",
      subject: {
        name: "Avery Example",
      },
    },
    findings: [],
    sources: [],
    evidence: [],
    connections: [],
    timeline: [],
    plan: [],
    warnings: [],
    summary: "Minimal synthetic investigation.",
    depth: "quick",
  };
}

export function makeFullInvestigation(id: string = VALID_REPORT_ID): Record<string, unknown> {
  return {
    schema_version: "1.0",
    id,
    created_at: "2026-11-18T09:00:00.000Z",
    updated_at: "2026-11-18T09:12:00.000Z",
    status: "complete",
    input: {
      schema_version: "1.0",
      subject: {
        type: "person",
        name: "Avery Example",
        location: "Synthetic City",
        aliases: ["A. Example", "エヴリー"],
        usernames: ["avery-example"],
        socials: [{ platform: "github", username: "avery-example" }],
        education: [
          {
            institution: "Example University",
            degree: "Computer Science",
            date: { start: "2018", end: "2022", precision: "year" },
            sources: ["https://example.edu/avery"],
          },
        ],
        professional: {
          company: "Northwind Robotics Lab",
          companies: ["Northwind Robotics Lab"],
          history: [{ role: "Engineer", date: { start: "2022-06", precision: "month" } }],
          note: "Extensible field allowed by subject.schema.json",
        },
        custom: { synthetic: true, purpose: "Compatibility testing only" },
        metadata: { fixture_version: 1 },
      },
      research: {
        depth: "standard",
        offline: true,
        ai: false,
        omit: ["email"],
        max_ai_calls: 10,
        max_output_tokens: 4000,
      },
      output: ["html", "json"],
      evidence: [
        {
          category: "education",
          field: "institution",
          value: "Example University",
          url: "https://example.edu/avery",
          excerpt: "Graduated from Example University",
          retrieved_at: "2026-11-18T09:00:00.000Z",
        },
      ],
    },
    findings: [
      {
        id: SYNTHETIC_FINDING_ID,
        category: "professional",
        field: "company",
        value: "Northwind Robotics Lab",
        status: "verified",
        source_ids: [SYNTHETIC_SOURCE_ID],
        confidence: {
          score: null,
          explanation: "Exact field from synthetic fixture.",
        },
        identity: "anchored",
      },
    ],
    sources: [
      {
        id: SYNTHETIC_SOURCE_ID,
        adapter: "github",
        url: "https://api.github.com/users/avery-example",
        retrieved_at: "2026-11-18T09:01:00.000Z",
        status: "ok",
        cached: false,
        adapter_version: "gen2-json-v1",
        snapshot_hash: SYNTHETIC_SNAPSHOT_HASH,
        pages: 1,
      },
    ],
    evidence: [
      {
        id: SYNTHETIC_EVIDENCE_ID,
        finding_id: SYNTHETIC_FINDING_ID,
        source_id: SYNTHETIC_SOURCE_ID,
        excerpt: "company: Northwind Robotics Lab",
        retrieved_at: "2026-11-18T09:01:00.000Z",
      },
    ],
    connections: [
      {
        name: "Northwind Robotics Lab",
        relationship: "public organization membership",
        source_ids: [SYNTHETIC_SOURCE_ID],
        status: "lead",
      },
    ],
    timeline: [
      {
        title: "Joined Northwind Robotics Lab",
        date: { start: "2024-02-29", precision: "day", uncertain: false },
        source_ids: [SYNTHETIC_SOURCE_ID],
        status: "verified",
      },
    ],
    plan: ["Check supplied GitHub profile"],
    warnings: ["Synthetic fixture only."],
    summary: "1 source retrieved; 1 source-backed field.",
    depth: "standard",
    research_timing: {
      started_at: "2026-11-18T09:00:00.000Z",
      finished_at: "2026-11-18T09:12:00.000Z",
      duration_ms: 720000,
    },
    usage: {
      calls: [
        {
          endpoint: "/chat/completions",
          started_at: "2026-11-18T09:02:00.000Z",
          finished_at: "2026-11-18T09:02:03.000Z",
          status: 200,
          prompt_tokens: 120,
          completion_tokens: 60,
          cache_hit_tokens: 0,
          cache_miss_tokens: 120,
          billable_tool: false,
          model: "deepseek-flash",
          usage_observed: true,
        },
      ],
      totals: {
        model_calls: 1,
        search_calls: 0,
        fetch_calls: 0,
        prompt_tokens: 120,
        completion_tokens: 60,
      },
      estimated_usd_min: 0.000054,
      estimated_usd_max: 0.000108,
      pricing_source: "https://example.org/pricing",
      pricing_note: "Synthetic estimate only.",
    },
    portrait: {
      data_url: "data:image/png;base64,iVBORw0KGgo=",
      source_id: SYNTHETIC_SOURCE_ID,
      original_url: "https://example.org/avatar.png",
      retrieved_at: "2026-11-18T09:01:00.000Z",
      caption: "Synthetic placeholder portrait",
    },
    reviews: [
      {
        id: "review-0001",
        finding_id: SYNTHETIC_FINDING_ID,
        evidence_hash: SYNTHETIC_FINDING_FINGERPRINT,
        decision: "accepted",
        identity: "matched",
        reason: "Verified against synthetic primary fixture.",
        analyst: "Synthetic Analyst",
        created_at: "2026-11-18T09:10:00.000Z",
      },
    ],
    tasks: [
      {
        id: SYNTHETIC_SOURCE_ID,
        adapter: "github",
        url: "https://api.github.com/users/avery-example",
        status: "succeeded",
        started_at: "2026-11-18T09:01:00.000Z",
        finished_at: "2026-11-18T09:01:01.000Z",
      },
    ],
    ai: {
      provider: "deepseek",
      model: "deepseek-flash",
      status: "complete",
      limitations: ["Synthetic test prose only."],
      sections: [
        {
          title: "Overview",
          blocks: [
            { type: "subheading", title: "Background" },
            {
              type: "paragraph",
              text: "Avery Example is listed at Northwind Robotics Lab — é 🚀.",
              evidence_ids: [SYNTHETIC_EVIDENCE_ID],
            },
            {
              type: "quote",
              text: "Northwind Robotics Lab",
              evidence_ids: [SYNTHETIC_EVIDENCE_ID],
            },
            {
              type: "list",
              ordered: false,
              items: [
                {
                  text: "Listed company: Northwind Robotics Lab",
                  evidence_ids: [SYNTHETIC_EVIDENCE_ID],
                },
              ],
            },
            {
              type: "table",
              caption: "Summary table",
              columns: ["Field", "Value"],
              rows: [
                {
                  cells: ["company", "Northwind Robotics Lab"],
                  evidence_ids: [SYNTHETIC_EVIDENCE_ID],
                },
              ],
            },
          ],
          paragraphs: [
            {
              text: "Avery Example is listed at Northwind Robotics Lab.",
              evidence_ids: [SYNTHETIC_EVIDENCE_ID],
            },
          ],
        },
      ],
    },
  };
}
