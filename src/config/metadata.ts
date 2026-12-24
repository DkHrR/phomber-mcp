import { readFileSync } from "node:fs";
import { z } from "zod/v4";

const PackageMetadataSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
});

export type PackageMetadata = Readonly<z.infer<typeof PackageMetadataSchema>>;

function loadPackageMetadata(): PackageMetadata {
  const packageUrl = new URL("../../package.json", import.meta.url);
  const raw: unknown = JSON.parse(readFileSync(packageUrl, "utf8"));
  const parsed = PackageMetadataSchema.parse(raw);
  return Object.freeze({ name: parsed.name, version: parsed.version });
}

export const PACKAGE_METADATA: PackageMetadata = loadPackageMetadata();
