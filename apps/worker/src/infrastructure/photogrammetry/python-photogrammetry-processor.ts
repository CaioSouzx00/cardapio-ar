import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CAPTURE_PROTOCOL_VERSION,
  captureProcessingStageSchema,
  evaluateCaptureProtocol,
  pythonWorkerInputManifestSchema,
  pythonWorkerOutputManifestSchema,
  type PipelineConfigSnapshot,
  type PythonWorkerOutputManifest,
} from "@cardapio/contracts";
import { sanitizeFailureReason } from "../../application/backoff.js";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CapturePhotoInput,
  type CaptureProcessor,
  type CaptureProgressUpdate,
  type ClaimedCaptureJob,
  type CompletedModelArtifact,
} from "../../domain/capture-job.js";

const SAFE_MODEL_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.glb$/;
const MAX_STDIO_CHARS = 256 * 1024;

export type PythonPhotogrammetryProcessorOptions = {
  photoStorageDir: string;
  modelStorageDir: string;
  tempWorkRoot?: string;
  pythonExecutable?: string;
  pythonModuleRoot: string;
  glbToolsCommand?: string[] | null;
  pipelineConfig: PipelineConfigSnapshot;
  allowTestFixture?: boolean;
};

export function resolveDefaultPythonExecutable(repoRootDir: string): string {
  const configured = process.env.PHOTOGRAMMETRY_PYTHON_BIN?.trim();
  if (configured) return configured;

  const winVenv = path.join(
    repoRootDir,
    "apps",
    "photogrammetry-worker",
    ".venv",
    "Scripts",
    "python.exe",
  );
  if (existsSync(winVenv)) return winVenv;

  const posixVenv = path.join(
    repoRootDir,
    "apps",
    "photogrammetry-worker",
    ".venv",
    "bin",
    "python",
  );
  if (existsSync(posixVenv)) return posixVenv;

  return process.platform === "win32" ? "python" : "python3";
}

export function resolveDefaultGlbToolsCommand(workerPackageRoot: string): string[] | null {
  const compiledCli = path.join(workerPackageRoot, "dist", "infrastructure", "glb-tools-cli.js");
  if (existsSync(compiledCli)) {
    return [process.execPath, compiledCli];
  }
  const sourceCli = path.join(workerPackageRoot, "src", "infrastructure", "glb-tools-cli.ts");
  if (existsSync(sourceCli)) {
    const req = createRequire(path.join(workerPackageRoot, "package.json"));
    const tsxLoaderUrl = pathToFileURL(req.resolve("tsx")).href;
    return [process.execPath, "--import", tsxLoaderUrl, sourceCli];
  }
  return null;
}

function appendBounded(current: string, chunk: Buffer): string {
  const next = current + chunk.toString("utf8");
  if (next.length <= MAX_STDIO_CHARS) return next;
  return next.slice(next.length - MAX_STDIO_CHARS);
}

export class PythonPhotogrammetryProcessor implements CaptureProcessor {
  private readonly resolvedPhotoRoot: string;
  private readonly resolvedModelRoot: string;
  private readonly resolvedTempRoot: string;
  private readonly resolvedModuleRoot: string;
  private readonly pythonExecutable: string;
  private readonly glbToolsCommand: string[] | null;
  private readonly pipelineConfig: PipelineConfigSnapshot;
  private readonly allowTestFixture: boolean;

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
  }

  private resolveSafeModelPath(storageKey: string): string {
    if (!SAFE_MODEL_KEY_RE.test(storageKey)) {
      throw new PermanentProcessingError("invalid_artifact_key", "Chave de artefato GLB inválida.");
    }
    const targetPath = path.resolve(this.resolvedModelRoot, storageKey);
    if (!targetPath.startsWith(this.resolvedModelRoot + path.sep)) {
      throw new PermanentProcessingError(
        "invalid_artifact_key",
        "Caminho de artefato GLB fora do diretório autorizado.",
      );
    }
    return targetPath;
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
    const artifactOutputPath = this.resolveSafeModelPath(artifactStorageKey);
    const stagingDir = await mkdtemp(
      path.join(this.resolvedTempRoot, `node-stage-${input.job.id.slice(0, 8)}-`),
    );

    try {
      const manifestPath = path.join(stagingDir, "input-manifest.json");
      const manifest = pythonWorkerInputManifestSchema.parse({
        jobId: input.job.id,
        captureId: input.job.captureId,
        dishId: input.job.dishId,
        restaurantId: input.job.restaurantId,
        protocolVersion: CAPTURE_PROTOCOL_VERSION,
        artifactVersion: input.job.nextArtifactVersion,
        photoStorageDir: this.resolvedPhotoRoot,
        artifactOutputPath,
        tempWorkRoot: this.resolvedTempRoot,
        photos: input.photos.map((p) => ({
          slotKey: p.slotKey,
          angleGroup: p.angleGroup,
          storageKey: p.storageKey,
          sha256Hex: p.sha256Hex,
          byteSize: p.byteSize,
          width: p.width,
          height: p.height,
        })),
        pipelineConfig: this.pipelineConfig,
        glbToolsCommand: this.glbToolsCommand,
      });

      await writeFile(manifestPath, JSON.stringify(manifest), {
        encoding: "utf8",
        mode: 0o600,
      });

      const result = await this.invokePythonWorker(
        manifestPath,
        stagingDir,
        input.job.id,
        input.signal,
        input.reportProgress,
      );
      if (result.status === "failed") {
        await unlink(artifactOutputPath).catch(() => undefined);
        if (result.retryable) {
          throw new TransientProcessingError(result.failureCode, result.failureReason);
        }
        throw new PermanentProcessingError(result.failureCode, result.failureReason);
      }

      if (!result.eligibleForPublish || !result.validationReport.valid) {
        await unlink(artifactOutputPath).catch(() => undefined);
        throw new PermanentProcessingError(
          "glb_validation_failed",
          "O modelo GLB foi reprovado na validação automatizada.",
        );
      }

      const glbBytes = await readFile(artifactOutputPath).catch(() => null);
      if (!glbBytes) {
        throw new PermanentProcessingError(
          "artifact_missing",
          "O artefato GLB não foi encontrado após o processamento.",
        );
      }

      const actualSha256 = createHash("sha256").update(glbBytes).digest("hex");
      if (
        actualSha256 !== result.sha256Hex ||
        glbBytes.byteLength !== result.qualityMetrics.byteSize
      ) {
        await unlink(artifactOutputPath).catch(() => undefined);
        throw new PermanentProcessingError(
          "artifact_integrity_mismatch",
          "Integridade do GLB gerado divergiu após a escrita no storage.",
        );
      }

      return {
        artifactVersion: input.job.nextArtifactVersion,
        storageKey: artifactStorageKey,
        sha256Hex: actualSha256,
        byteSize: glbBytes.byteLength,
        triangleCount: result.qualityMetrics.triangleCount,
        vertexCount: result.qualityMetrics.vertexCount,
        textureCount: result.qualityMetrics.textureCount,
        pipelineVersion: result.pipelineVersion,
        engine: result.engine,
        engineVersion: result.engineVersion,
        toolVersions: result.toolVersions,
        pipelineConfig: result.pipelineConfig,
        dimensions: result.dimensions,
        compression: result.compression,
        qualityMetrics: result.qualityMetrics,
        validationReport: result.validationReport,
        eligibleForPublish: true,
      };
    } catch (error) {
      await unlink(artifactOutputPath).catch(() => undefined);
      throw error;
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private invokePythonWorker(
    manifestPath: string,
    stagingDir: string,
    expectedJobId: string,
    signal: AbortSignal,
    reportProgress?: (update: CaptureProgressUpdate) => Promise<void>,
  ): Promise<PythonWorkerOutputManifest> {
    return new Promise((resolve, reject) => {
      const threads = String(this.pipelineConfig.maxCpuThreads);
      // Isolated sanitized environment: never pass DB/Redis/Auth secrets to child pipeline.
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH ?? "",
        PYTHONPATH: this.resolvedModuleRoot,
        PYTHONUTF8: "1",
        OMP_NUM_THREADS: threads,
        OPENBLAS_NUM_THREADS: threads,
        MKL_NUM_THREADS: threads,
        TMPDIR: stagingDir,
        TEMP: stagingDir,
        TMP: stagingDir,
      };

      if (process.platform === "win32") {
        if (process.env.SYSTEMROOT) env.SYSTEMROOT = process.env.SYSTEMROOT;
        if (process.env.COMSPEC) env.COMSPEC = process.env.COMSPEC;
        if (process.env.WINDIR) env.WINDIR = process.env.WINDIR;
      }
      if (this.allowTestFixture) {
        env.PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE = "1";
      }
      if (process.env.PHOTOGRAMMETRY_EXTERNAL_CMD) {
        env.PHOTOGRAMMETRY_EXTERNAL_CMD = process.env.PHOTOGRAMMETRY_EXTERNAL_CMD;
      }
      if (process.env.PHOTOGRAMMETRY_EXTERNAL_VERSION) {
        env.PHOTOGRAMMETRY_EXTERNAL_VERSION = process.env.PHOTOGRAMMETRY_EXTERNAL_VERSION;
      }
      if (process.env.TOKTX_PATH) env.TOKTX_PATH = process.env.TOKTX_PATH;
      if (process.env.KTX_CLI_PATH) env.KTX_CLI_PATH = process.env.KTX_CLI_PATH;

      const child = spawn(
        this.pythonExecutable,
        ["-m", "photogrammetry_worker", "--manifest", manifestPath],
        {
          cwd: stagingDir,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );

      let stdout = "";
      let stderr = "";
      let stderrLineBuffer = "";
      let progressChain: Promise<void> = Promise.resolve();
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;

      const processStageLine = (rawLine: string) => {
        if (!reportProgress) return;
        const trimmed = rawLine.trim();
        if (!trimmed.startsWith("{")) return;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (!parsedJson || typeof parsedJson !== "object") return;
        const record = parsedJson as Record<string, unknown>;
        if (record.event !== "photogrammetry.stage_changed" || record.jobId !== expectedJobId) {
          return;
        }
        const stageParsed = captureProcessingStageSchema.safeParse(record.stage);
        if (!stageParsed.success) return;
        const rawPct = record.progressPercent;
        const progressPercent =
          rawPct === null || rawPct === undefined
            ? null
            : typeof rawPct === "number" && Number.isInteger(rawPct) && rawPct >= 0 && rawPct <= 100
              ? rawPct
              : null;
        progressChain = progressChain
          .then(() => reportProgress({ stage: stageParsed.data, progressPercent }))
          .catch(() => undefined);
      };

      const cleanupListeners = () => {
        if (killTimer) clearTimeout(killTimer);
        signal.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          child.kill("SIGKILL");
        }, 2_000);
        killTimer.unref();
      };

      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      child.stdout.on("data", (chunk: Buffer) => {
        stdout = appendBounded(stdout, chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = appendBounded(stderr, chunk);
        stderrLineBuffer += chunk.toString("utf8");
        if (stderrLineBuffer.length > 64 * 1024) {
          stderrLineBuffer = stderrLineBuffer.slice(-32 * 1024);
        }
        let newlineIdx = stderrLineBuffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = stderrLineBuffer.slice(0, newlineIdx);
          stderrLineBuffer = stderrLineBuffer.slice(newlineIdx + 1);
          processStageLine(line);
          newlineIdx = stderrLineBuffer.indexOf("\n");
        }
      });

      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(
          new PermanentProcessingError(
            "python_worker_spawn_failed",
            sanitizeFailureReason(err.message, "Não foi possível iniciar o worker Python."),
          ),
        );
      });

      child.once("close", (code, exitSignal) => {
        if (stderrLineBuffer.trim().length > 0) {
          processStageLine(stderrLineBuffer);
          stderrLineBuffer = "";
        }
        void progressChain.finally(() => {
          if (settled) return;
          settled = true;
          cleanupListeners();

          if (signal.aborted) {
            reject(
              new TransientProcessingError(
                "processing_aborted",
                "O processamento foi cancelado ou excedeu o tempo limite.",
              ),
            );
            return;
          }

          if (code === 137 || exitSignal === "SIGKILL") {
            reject(
              new PermanentProcessingError(
                "oom_killed",
                "O worker Python foi encerrado por limite de memória (OOM).",
              ),
            );
            return;
          }

          const lines = stdout
            .trim()
            .split(/\r?\n/)
            .filter((line) => line.trim().length > 0);
          const lastLine = lines[lines.length - 1];
          if (!lastLine) {
            const detail = sanitizeFailureReason(
              stderr,
              `Worker Python encerrou sem saída estruturada (código ${String(code)}).`,
            );
            reject(new TransientProcessingError("python_worker_crashed", detail));
            return;
          }

          let jsonRaw: unknown;
          try {
            jsonRaw = JSON.parse(lastLine);
          } catch {
            reject(
              new TransientProcessingError(
                "python_worker_invalid_output",
                "Worker Python retornou saída JSON inválida.",
              ),
            );
            return;
          }

          const parsed = pythonWorkerOutputManifestSchema.safeParse(jsonRaw);
          if (!parsed.success) {
            reject(
              new PermanentProcessingError(
                "python_worker_invalid_output",
                "Saída do worker Python não corresponde ao contrato esperado.",
              ),
            );
            return;
          }
          resolve(parsed.data);
        });
      });
    });
  }
}
