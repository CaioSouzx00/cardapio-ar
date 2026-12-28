import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { evaluateCaptureProtocol, type PipelineConfigSnapshot } from "@cardapio/contracts";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CapturePhotoInput,
  type CaptureProcessor,
  type CaptureProgressUpdate,
  type ClaimedCaptureJob,
  type CompletedModelArtifact,
} from "../../domain/capture-job.js";
import { resolveSafeModelPath, verifyAndBuildCompletedArtifact } from "./artifact-verifier.js";
import { resolveDefaultGlbToolsCommand, runPythonWorkerProcess } from "./python-process-runner.js";
import { writeWorkerInputManifest } from "./worker-manifest.js";

export { resolveDefaultGlbToolsCommand };

export type PythonPhotogrammetryProcessorOptions = {
  photoStorageDir: string;
  modelStorageDir: string;
  tempWorkRoot?: string | undefined;
  pythonExecutable?: string | undefined;
  pythonModuleRoot: string;
  glbToolsCommand?: string[] | null | undefined;
  pipelineConfig: PipelineConfigSnapshot;
  allowTestFixture?: boolean | undefined;
  childBaseEnv?: Readonly<Record<string, string>> | undefined;
};

export class PythonPhotogrammetryProcessor implements CaptureProcessor {
  private readonly resolvedPhotoRoot: string;
  private readonly resolvedModelRoot: string;
  private readonly resolvedTempRoot: string;
  private readonly resolvedModuleRoot: string;
  private readonly pythonExecutable: string;
  private readonly glbToolsCommand: string[] | null;
  private readonly pipelineConfig: PipelineConfigSnapshot;
  private readonly allowTestFixture: boolean;
  private readonly childBaseEnv: Readonly<Record<string, string>>;

  constructor(options: PythonPhotogrammetryProcessorOptions) {
    this.resolvedPhotoRoot = path.resolve(options.photoStorageDir);
    this.resolvedModelRoot = path.resolve(options.modelStorageDir);
    this.resolvedTempRoot = path.resolve(
      options.tempWorkRoot ?? path.join(os.tmpdir(), "cardapio-photogrammetry"),
    );
    this.resolvedModuleRoot = path.resolve(options.pythonModuleRoot);
    this.pythonExecutable = options.pythonExecutable ?? "python3";
    this.glbToolsCommand = options.glbToolsCommand ?? null;
    this.pipelineConfig = options.pipelineConfig;
    this.allowTestFixture = options.allowTestFixture ?? false;
    this.childBaseEnv = options.childBaseEnv ?? {};
  }

  async process(input: {
    job: ClaimedCaptureJob;
    photos: readonly CapturePhotoInput[];
    signal: AbortSignal;
    reportProgress?: (update: CaptureProgressUpdate) => Promise<void>;
  }): Promise<CompletedModelArtifact> {
    if (input.signal.aborted) {
      throw new TransientProcessingError(
        "processing_aborted",
        "Processamento abortado antes do início.",
      );
    }

    const validation = evaluateCaptureProtocol(
      input.photos.map((photo) => ({
        slotKey: photo.slotKey,
        angleGroup: photo.angleGroup,
        width: photo.width,
        height: photo.height,
      })),
    );
    if (!validation.complete) {
      throw new PermanentProcessingError(
        "capture_incomplete",
        "Conjunto de fotos não atende ao protocolo mínimo v1.",
      );
    }

    await mkdir(this.resolvedModelRoot, { recursive: true });
    await mkdir(this.resolvedTempRoot, { recursive: true });

    const artifactStorageKey = `${randomUUID()}.glb`;
    const artifactOutputPath = resolveSafeModelPath(this.resolvedModelRoot, artifactStorageKey);
    const stagingDir = await mkdtemp(
      path.join(this.resolvedTempRoot, `node-stage-${input.job.id.slice(0, 8)}-`),
    );

    try {
      const manifestPath = await writeWorkerInputManifest({
        stagingDir,
        job: input.job,
        photos: input.photos,
        photoStorageDir: this.resolvedPhotoRoot,
        artifactOutputPath,
        tempWorkRoot: this.resolvedTempRoot,
        pipelineConfig: this.pipelineConfig,
        glbToolsCommand: this.glbToolsCommand,
      });

      const result = await runPythonWorkerProcess({
        pythonExecutable: this.pythonExecutable,
        resolvedModuleRoot: this.resolvedModuleRoot,
        manifestPath,
        stagingDir,
        expectedJobId: input.job.id,
        maxCpuThreads: this.pipelineConfig.maxCpuThreads,
        allowTestFixture: this.allowTestFixture,
        childBaseEnv: this.childBaseEnv,
        signal: input.signal,
        reportProgress: input.reportProgress,
      });
      if (result.status === "failed") {
        await unlink(artifactOutputPath).catch(() => undefined);
        if (result.retryable) {
          throw new TransientProcessingError(result.failureCode, result.failureReason);
        }
        throw new PermanentProcessingError(result.failureCode, result.failureReason);
      }

      return await verifyAndBuildCompletedArtifact({
        artifactOutputPath,
        artifactStorageKey,
        artifactVersion: input.job.nextArtifactVersion,
        result,
      });
    } catch (error) {
      await unlink(artifactOutputPath).catch(() => undefined);
      throw error;
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
