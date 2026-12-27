import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ModelArtifactStorage } from "../domain/capture.js";

const SAFE_MODEL_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.glb$/;

export class LocalModelStorage implements ModelArtifactStorage {
  private readonly resolvedRoot: string;

  constructor(rootDir: string) {
    this.resolvedRoot = path.resolve(rootDir);
  }

  async read(storageKey: string): Promise<Buffer | null> {
    if (!SAFE_MODEL_KEY_PATTERN.test(storageKey)) {
      throw new Error("Invalid model artifact storage key");
    }
    const targetPath = path.resolve(this.resolvedRoot, storageKey);
    if (!targetPath.startsWith(this.resolvedRoot + path.sep)) {
      throw new Error("Resolved model path escapes storage root");
    }
    try {
      return await readFile(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }
}
