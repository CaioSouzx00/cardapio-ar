import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import type { PythonWorkerOutputManifest } from "@cardapio/contracts";
import { PermanentProcessingError, type CompletedModelArtifact } from "../../domain/capture-job.js";

const SAFE_MODEL_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.glb$/;

export function resolveSafeModelPath(resolvedModelRoot: string, storageKey: string): string {
  if (!SAFE_MODEL_KEY_RE.test(storageKey)) {
    throw new PermanentProcessingError("invalid_artifact_key", "Chave de artefato GLB inválida.");
  }
  const targetPath = path.resolve(resolvedModelRoot, storageKey);
  if (!targetPath.startsWith(resolvedModelRoot + path.sep)) {
    throw new PermanentProcessingError(
      "invalid_artifact_key",
      "Caminho de artefato GLB fora do diretório autorizado.",
    );
  }
  return targetPath;
}

export async function verifyAndBuildCompletedArtifact(input: {
  artifactOutputPath: string;
  artifactStorageKey: string;
  artifactVersion: number;
  result: Extract<PythonWorkerOutputManifest, { status: "succeeded" }>;
}): Promise<CompletedModelArtifact> {
  if (!input.result.eligibleForPublish || !input.result.validationReport.valid) {
    await unlink(input.artifactOutputPath).catch(() => undefined);
    throw new PermanentProcessingError(
      "glb_validation_failed",
      "O modelo GLB foi reprovado na validação automatizada.",
    );
  }

  const glbBytes = await readFile(input.artifactOutputPath).catch(() => null);
  if (!glbBytes) {
    throw new PermanentProcessingError(
      "artifact_missing",
      "O artefato GLB não foi encontrado após o processamento.",
    );
  }

  const actualSha256 = createHash("sha256").update(glbBytes).digest("hex");
  if (
    actualSha256 !== input.result.sha256Hex ||
    glbBytes.byteLength !== input.result.qualityMetrics.byteSize
  ) {
    await unlink(input.artifactOutputPath).catch(() => undefined);
    throw new PermanentProcessingError(
      "artifact_integrity_mismatch",
      "Integridade do GLB gerado divergiu após a escrita no storage.",
    );
  }

  return {
    artifactVersion: input.artifactVersion,
    storageKey: input.artifactStorageKey,
    sha256Hex: actualSha256,
    byteSize: glbBytes.byteLength,
    triangleCount: input.result.qualityMetrics.triangleCount,
    vertexCount: input.result.qualityMetrics.vertexCount,
    textureCount: input.result.qualityMetrics.textureCount,
    pipelineVersion: input.result.pipelineVersion,
    engine: input.result.engine,
    engineVersion: input.result.engineVersion,
    toolVersions: input.result.toolVersions,
    pipelineConfig: input.result.pipelineConfig,
    dimensions: input.result.dimensions,
    compression: input.result.compression,
    qualityMetrics: input.result.qualityMetrics,
    validationReport: input.result.validationReport,
    eligibleForPublish: true,
  };
}
