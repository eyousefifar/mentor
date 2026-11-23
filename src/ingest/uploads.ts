import { mkdirSync, existsSync, readdirSync, unlinkSync } from "node:fs";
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

/** Drop every file saved in the upload directory. */
export function clearUploadDir(uploadDir: string): void {
  let names: string[];
  try {
    names = readdirSync(uploadDir);
  } catch {
    return;
  }
  const root = path.resolve(uploadDir);
  for (const name of names) {
    const full = path.resolve(root, name);
    if (full !== root && !full.startsWith(`${root}${path.sep}`)) continue;
    try {
      unlinkSync(full);
    } catch {
      // a subdirectory, or already gone
    }
  }
}

/** Drop saved upload bytes for one source. Names are `<sourceId>.<ext>` only. */
export function removeSourceUploads(uploadDir: string, sourceId: string): void {
  let names: string[];
  try {
    names = readdirSync(uploadDir);
  } catch {
    return;
  }
  const root = path.resolve(uploadDir);
  const prefix = `${sourceId}.`;
  for (const name of names) {
    if (name !== sourceId && !name.startsWith(prefix)) continue;
    const full = path.resolve(root, name);
    if (full !== root && !full.startsWith(`${root}${path.sep}`)) continue;
    try {
      unlinkSync(full);
    } catch {
      // already gone
    }
  }
}
