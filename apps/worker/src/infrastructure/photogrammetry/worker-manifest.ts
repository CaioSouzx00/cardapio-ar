import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CAPTURE_PROTOCOL_VERSION,
  pythonWorkerInputManifestSchema,
  type PipelineConfigSnapshot,
} from "@cardapio/contracts";
import type { CapturePhotoInput, ClaimedCaptureJob } from "../../domain/capture-job.js";

export async function writeWorkerInputManifest(input: {
  stagingDir: string;
  job: ClaimedCaptureJob;
  photos: readonly CapturePhotoInput[];
  photoStorageDir: string;
  artifactOutputPath: string;
  tempWorkRoot: string;
  pipelineConfig: PipelineConfigSnapshot;
  glbToolsCommand: string[] | null;
}): Promise<string> {
  const manifestPath = path.join(input.stagingDir, "input-manifest.json");
  const manifest = pythonWorkerInputManifestSchema.parse({
    jobId: input.job.id,
    captureId: input.job.captureId,
    dishId: input.job.dishId,
    restaurantId: input.job.restaurantId,
    protocolVersion: CAPTURE_PROTOCOL_VERSION,
    artifactVersion: input.job.nextArtifactVersion,
    photoStorageDir: input.photoStorageDir,
    artifactOutputPath: input.artifactOutputPath,
    tempWorkRoot: input.tempWorkRoot,
    photos: input.photos.map((p) => ({
      slotKey: p.slotKey,
      angleGroup: p.angleGroup,
      storageKey: p.storageKey,
      sha256Hex: p.sha256Hex,
      byteSize: p.byteSize,
      width: p.width,
      height: p.height,
    })),
    pipelineConfig: input.pipelineConfig,
    glbToolsCommand: input.glbToolsCommand,
  });

  await writeFile(manifestPath, JSON.stringify(manifest), {
    encoding: "utf8",
    mode: 0o600,
  });
  return manifestPath;
}
