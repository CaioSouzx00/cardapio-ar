import { execFile } from "node:child_process";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NodeIO, type Document } from "@gltf-transform/core";
import {
  ALL_EXTENSIONS,
  EXTMeshoptCompression,
  KHRTextureBasisu,
} from "@gltf-transform/extensions";
import { dedup, meshopt, prune, textureCompress } from "@gltf-transform/functions";
import { validateBytes, version as validatorVersion } from "gltf-validator";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { readKtxCliPaths } from "../config.js";

const execFileAsync = promisify(execFile);
const KTX2_MAGIC = Buffer.from([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

type CliOptions = {
  command: "optimize-and-validate" | "validate";
  inputPath: string;
  outputPath?: string;
  maxTexturePx: number;
  maxBytes: number;
  enableMeshopt: boolean;
  enableKtx2: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const [commandRaw, ...rest] = argv;
  if (commandRaw !== "optimize-and-validate" && commandRaw !== "validate") {
    throw new Error(`Unsupported subcommand: ${commandRaw ?? ""}`);
  }
  let inputPath = "";
  let outputPath: string | undefined;
  let maxTexturePx = 1024;
  let maxBytes = 12 * 1024 * 1024;
  let enableMeshopt = false;
  let enableKtx2 = false;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--input") inputPath = rest[++i] ?? "";
    else if (arg === "--output") outputPath = rest[++i] ?? "";
    else if (arg === "--max-texture-px") maxTexturePx = Number(rest[++i] ?? 1024);
    else if (arg === "--max-bytes") maxBytes = Number(rest[++i] ?? 12 * 1024 * 1024);
    else if (arg === "--meshopt") enableMeshopt = true;
    else if (arg === "--ktx2") enableKtx2 = true;
  }

  if (!inputPath) throw new Error("--input is required");
  if (commandRaw === "optimize-and-validate" && !outputPath) {
    throw new Error("--output is required for optimize-and-validate");
  }

  return {
    command: commandRaw,
    inputPath,
    ...(outputPath ? { outputPath } : {}),
    maxTexturePx: Math.max(256, Math.min(4096, Math.floor(maxTexturePx) || 1024)),
    maxBytes: Math.max(1024, Math.floor(maxBytes) || 12 * 1024 * 1024),
    enableMeshopt,
    enableKtx2,
  };
}

async function createConfiguredIo(): Promise<NodeIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    "meshopt.encoder": MeshoptEncoder,
    "meshopt.decoder": MeshoptDecoder,
  });
}

async function findKtxCli(): Promise<{ tool: "toktx" | "ktx"; bin: string } | null> {
  const ktxPaths = readKtxCliPaths();
  const candidates: Array<{ tool: "toktx" | "ktx"; names: string[] }> = [
    { tool: "toktx", names: ktxPaths.toktxPath ? [ktxPaths.toktxPath] : ["toktx"] },
    { tool: "ktx", names: ktxPaths.ktxCliPath ? [ktxPaths.ktxCliPath] : ["ktx"] },
  ];
  for (const candidate of candidates) {
    for (const bin of candidate.names) {
      try {
        await execFileAsync(bin, ["--version"], { timeout: 3_000 });
        return { tool: candidate.tool, bin };
      } catch {
        // try next
      }
    }
  }
  return null;
}

async function tryApplyKtx2(
  doc: Document,
  enableKtx2: boolean,
): Promise<{ applied: boolean; reason: string; ktxVersion?: string }> {
  if (!enableKtx2) {
    return { applied: false, reason: "ktx2_disabled_by_config" };
  }
  const textures = doc.getRoot().listTextures();
  if (textures.length === 0) {
    return { applied: false, reason: "no_textures_in_model" };
  }
  const cli = await findKtxCli();
  if (!cli) {
    return { applied: false, reason: "ktx_cli_unavailable_fallback_png" };
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-ktx2-"));
  try {
    const versionOut = await execFileAsync(cli.bin, ["--version"], { timeout: 3_000 });
    const ktxVersion = (versionOut.stdout || versionOut.stderr || cli.tool)
      .trim()
      .split(/\r?\n/)[0];

    for (const [idx, texture] of textures.entries()) {
      const imageBytes = texture.getImage();
      if (!imageBytes) continue;
      const inPng = path.join(tempDir, `tex-${idx}.png`);
      const outKtx = path.join(tempDir, `tex-${idx}.ktx2`);
      await writeFile(inPng, imageBytes);

      const args =
        cli.tool === "toktx"
          ? ["--t2", "--encode", "etc1s", "--qlevel", "128", outKtx, inPng]
          : ["create", "--format", "R8G8B8A8_SRGB", "--encode", "basis-lz", inPng, outKtx];
      await execFileAsync(cli.bin, args, { timeout: 30_000 });
      const ktxBytes = await readFile(outKtx);
      if (!Buffer.from(ktxBytes.subarray(0, 12)).equals(KTX2_MAGIC)) {
        throw new Error("Generated file is not a valid KTX2 container");
      }
      texture.setImage(new Uint8Array(ktxBytes));
      texture.setMimeType("image/ktx2");
    }

    doc.createExtension(KHRTextureBasisu).setRequired(true);
    return {
      applied: true,
      reason: `ktx2_encoded_via_${cli.tool}`,
      ...(ktxVersion ? { ktxVersion } : {}),
    };
  } catch (error) {
    return {
      applied: false,
      reason: `ktx2_failed_fallback_png:${error instanceof Error ? error.name : "error"}`,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function validateGlbBuffer(
  glbBytes: Uint8Array,
  maxBytes: number,
  io: NodeIO,
): Promise<{
  valid: boolean;
  validatorName: string;
  validatorVersion: string;
  errorCount: number;
  warningCount: number;
  viewerOpenable: boolean;
  issues: string[];
}> {
  const report = await validateBytes(glbBytes, {
    format: "glb",
    writeTimestamp: false,
    maxIssues: 30,
  });

  let viewerOpenable = false;
  const issues: string[] = [];

  for (const msg of report.issues.messages) {
    if (msg.severity === 0) {
      issues.push(`${msg.code}: ${msg.message}`);
    }
  }

  if (glbBytes.byteLength > maxBytes) {
    issues.push(`GLB size (${glbBytes.byteLength}) exceeds limit (${maxBytes})`);
  }

  try {
    const decoded = await io.readBinary(glbBytes);
    const meshes = decoded.getRoot().listMeshes();
    const hasPrimitives = meshes.some((mesh) => mesh.listPrimitives().length > 0);
    viewerOpenable = meshes.length > 0 && hasPrimitives;
  } catch (error) {
    issues.push(`Viewer decode failed: ${error instanceof Error ? error.message : "unknown"}`);
  }

  const errorCount = report.issues.numErrors + (glbBytes.byteLength > maxBytes ? 1 : 0);
  return {
    valid: errorCount === 0 && viewerOpenable,
    validatorName: "gltf-validator",
    validatorVersion: report.validatorVersion || validatorVersion(),
    errorCount,
    warningCount: report.issues.numWarnings,
    viewerOpenable,
    issues: issues.slice(0, 50),
  };
}

async function writeAtomic(targetPath: string, bytes: Uint8Array): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, bytes);
  try {
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const io = await createConfiguredIo();

  if (options.command === "validate") {
    const inputBytes = new Uint8Array(await readFile(options.inputPath));
    const validation = await validateGlbBuffer(inputBytes, options.maxBytes, io);
    process.stdout.write(`${JSON.stringify({ validation })}\n`);
    process.exitCode = validation.valid ? 0 : 2;
    return;
  }

  const baseDoc = await io.read(options.inputPath);
  await baseDoc.transform(
    dedup(),
    prune(),
    textureCompress({
      resize: [options.maxTexturePx, options.maxTexturePx],
    }),
  );

  const ktxResult = await tryApplyKtx2(baseDoc, options.enableKtx2);
  if (!ktxResult.applied) {
    // Ensure KHR_texture_basisu extension is not left dangling if KTX2 fallback happened
    for (const ext of baseDoc.getRoot().listExtensionsUsed()) {
      if (ext.extensionName === KHRTextureBasisu.EXTENSION_NAME) {
        ext.dispose();
      }
    }
  }

  const baselineBytes = await io.writeBinary(baseDoc);
  let chosenBytes = baselineBytes;
  let meshoptApplied = false;
  let meshoptReason = options.enableMeshopt ? "meshopt_skipped" : "meshopt_disabled_by_config";

  if (options.enableMeshopt) {
    try {
      const candidateDoc = await io.readBinary(baselineBytes);
      await candidateDoc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium" }));
      candidateDoc.createExtension(EXTMeshoptCompression).setRequired(true);
      const candidateBytes = await io.writeBinary(candidateDoc);
      const candidateValidation = await validateGlbBuffer(candidateBytes, options.maxBytes, io);
      if (candidateValidation.valid && candidateValidation.viewerOpenable) {
        chosenBytes = candidateBytes;
        meshoptApplied = true;
        meshoptReason = "meshopt_validated_with_decoder";
      } else {
        meshoptReason = "meshopt_validation_failed_fallback_uncompressed";
      }
    } catch (error) {
      meshoptReason = `meshopt_error_fallback:${error instanceof Error ? error.name : "error"}`;
    }
  }

  const finalValidation = await validateGlbBuffer(chosenBytes, options.maxBytes, io);
  await writeAtomic(options.outputPath!, chosenBytes);

  const toolVersions: Record<string, string> = {
    "gltf-transform": "4.x",
    "gltf-validator": finalValidation.validatorVersion,
    meshoptimizer: meshoptApplied ? "1.3.0" : "not-applied",
  };
  if (ktxResult.ktxVersion) {
    toolVersions["ktx-cli"] = ktxResult.ktxVersion;
  }

  process.stdout.write(
    `${JSON.stringify({
      compression: {
        ktx2Applied: ktxResult.applied,
        ktx2Requested: options.enableKtx2,
        ktx2Reason: ktxResult.reason,
        meshoptApplied,
        meshoptRequested: options.enableMeshopt,
        meshoptReason,
      },
      validation: finalValidation,
      toolVersions,
      byteSize: chosenBytes.byteLength,
    })}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
