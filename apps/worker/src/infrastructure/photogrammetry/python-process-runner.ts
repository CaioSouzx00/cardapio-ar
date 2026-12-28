import { spawn } from "node:child_process";
import { context, metrics, propagation } from "@opentelemetry/api";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  captureProcessingStageSchema,
  pythonWorkerOutputManifestSchema,
  type PythonWorkerOutputManifest,
} from "@cardapio/contracts";
import { sanitizeFailureReason } from "../../application/failure-reason.js";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CaptureProgressUpdate,
} from "../../domain/capture-job.js";

const MAX_STDIO_CHARS = 256 * 1024;
const stageDuration = metrics
  .getMeter("@cardapio/worker")
  .createHistogram("capture.photogrammetry.stage.duration", { unit: "ms" });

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

export function runPythonWorkerProcess(input: {
  pythonExecutable: string;
  resolvedModuleRoot: string;
  manifestPath: string;
  stagingDir: string;
  expectedJobId: string;
  maxCpuThreads: number;
  allowTestFixture: boolean;
  childBaseEnv: Readonly<Record<string, string>>;
  signal: AbortSignal;
  reportProgress?: ((update: CaptureProgressUpdate) => Promise<void>) | undefined;
}): Promise<PythonWorkerOutputManifest> {
  return new Promise((resolve, reject) => {
    const threads = String(input.maxCpuThreads);
    const traceHeaders: Record<string, string> = {};
    propagation.inject(context.active(), traceHeaders);
    const env: NodeJS.ProcessEnv = {
      ...input.childBaseEnv,
      TRACEPARENT: traceHeaders.traceparent,
      ...(traceHeaders.tracestate ? { TRACESTATE: traceHeaders.tracestate } : {}),
      PYTHONPATH: input.resolvedModuleRoot,
      PYTHONUTF8: "1",
      OMP_NUM_THREADS: threads,
      OPENBLAS_NUM_THREADS: threads,
      MKL_NUM_THREADS: threads,
      TMPDIR: input.stagingDir,
      TEMP: input.stagingDir,
      TMP: input.stagingDir,
    };
    if (input.allowTestFixture) {
      env.PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE = "1";
    }

    const child = spawn(
      input.pythonExecutable,
      ["-m", "photogrammetry_worker", "--manifest", input.manifestPath],
      {
        cwd: input.stagingDir,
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
      if (!input.reportProgress) return;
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
      if (record.event !== "photogrammetry.stage_changed" || record.jobId !== input.expectedJobId) {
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
        .then(() => input.reportProgress?.({ stage: stageParsed.data, progressPercent }))
        .catch(() => undefined);
    };

    const cleanupListeners = () => {
      if (killTimer) clearTimeout(killTimer);
      input.signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, 2_000);
      killTimer.unref();
    };

    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener("abort", onAbort, { once: true });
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

        if (input.signal.aborted) {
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
        for (const [stage, durationMs] of Object.entries(parsed.data.stageDurationsMs)) {
          stageDuration.record(durationMs, { stage });
        }
        resolve(parsed.data);
      });
    });
  });
}
