import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PhotoStorage } from "../domain/capture.js";

const SAFE_STORAGE_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export class LocalPhotoStorage implements PhotoStorage {
  private readonly resolvedRoot: string;

  constructor(rootDir: string) {
    this.resolvedRoot = path.resolve(rootDir);
  }

  private resolveSafePath(storageKey: string): string {
    if (!SAFE_STORAGE_KEY_PATTERN.test(storageKey)) {
      throw new Error("Invalid capture storage key");
    }
    const targetPath = path.resolve(this.resolvedRoot, storageKey);
    if (!targetPath.startsWith(this.resolvedRoot + path.sep)) {
      throw new Error("Resolved storage path escapes storage root");
    }
    return targetPath;
  }

  async save(storageKey: string, content: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(this.resolvedRoot, { recursive: true });
    const tempPath = `${targetPath}.${randomUUID()}.tmp`;
    await writeFile(tempPath, content, { flag: "wx" });
    try {
      await rename(tempPath, targetPath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  async read(storageKey: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      return await readFile(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async remove(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await unlink(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}
