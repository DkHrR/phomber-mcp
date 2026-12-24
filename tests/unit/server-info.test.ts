import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PACKAGE_METADATA } from "../../src/config/metadata.js";
import {
  SERVER_INFO_TOOL_NAME,
  ServerInfoInputSchema,
  ServerInfoOutputSchema,
  getServerInfo,
} from "../../src/tools/server-info.js";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

describe("PACKAGE_METADATA", () => {
  it("matches package.json as the single source of truth", () => {
    expect(PACKAGE_METADATA.name).toBe(pkg.name);
    expect(PACKAGE_METADATA.version).toBe(pkg.version);
    expect(Object.isFrozen(PACKAGE_METADATA)).toBe(true);
  });
});

describe("server_info", () => {
  it("uses the expected diagnostic tool name", () => {
    expect(SERVER_INFO_TOOL_NAME).toBe("server_info");
  });

  it("returns validated minimal metadata without sensitive fields", () => {
    const info = getServerInfo();
    expect(ServerInfoOutputSchema.parse(info)).toEqual({
      name: pkg.name,
      version: pkg.version,
      transport: "stdio",
      readOnly: true,
      status: "ready",
    });
    expect(Object.keys(info).sort()).toEqual([
      "name",
      "readOnly",
      "status",
      "transport",
      "version",
    ]);
  });

  it("accepts an empty object and rejects unknown input fields", () => {
    expect(ServerInfoInputSchema.safeParse({}).success).toBe(true);
    expect(ServerInfoInputSchema.safeParse({ unexpected: true }).success).toBe(false);
  });
});
