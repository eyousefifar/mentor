import { mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { SourceKind } from "./types";

const EXT_BY_KIND: Record<SourceKind, string> = {
  pdf: "pdf",
  youtube: "vtt",
  markdown: "md",
  web_article: "html",
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function ensureUploadDir(uploadDir: string): void {
  mkdirSync(uploadDir, { recursive: true });
}

export function uploadPathFor(uploadDir: string, sourceId: string, kind: SourceKind): string {
  return path.join(uploadDir, `${sourceId}.${EXT_BY_KIND[kind]}`);
}

export function existingUploadPath(uploadDir: string, sourceId: string, kind: SourceKind): string | null {
  const candidate = uploadPathFor(uploadDir, sourceId, kind);
  return existsSync(candidate) ? candidate : null;
}

export async function writeUpload(uploadPath: string, bytes: Uint8Array): Promise<void> {
  await Bun.write(uploadPath, bytes);
}
