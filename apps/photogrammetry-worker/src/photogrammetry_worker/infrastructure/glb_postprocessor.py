from __future__ import annotations

import json
import shutil
import struct
import subprocess
import time
from pathlib import Path
from typing import Any

import pygltflib

from ..domain.errors import PartialStageError, ProcessingTimeoutError, sanitize_failure_reason
from ..domain.models import (
    ModelCompressionInfo,
    ModelDimensions,
    ModelValidationChecks,
    ModelValidationReport,
    PipelineConfig,
)
from .workspace import build_sanitized_subprocess_env, check_deadline

_GLTF_MAGIC = 0x46546C67
_JSON_CHUNK_TYPE = 0x4E4F534A
_BIN_CHUNK_TYPE = 0x004E4942
_KTX2_MAGIC = bytes([0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A])
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_JPEG_MAGIC = b"\xff\xd8\xff"


def inspect_glb_structure(glb_path: Path, dimensions: ModelDimensions, max_bytes: int) -> ModelValidationReport:
    """Validate binary GLB container, JSON chunk, materials, UVs, textures, scale, and orientation."""
    issues: list[str] = []
    if not glb_path.is_file():
        return ModelValidationReport(
            valid=False,
            validator_name="python-pygltflib",
            validator_version=str(getattr(pygltflib, "__version__", "1.16")),
            error_count=1,
            warning_count=0,
            checks=ModelValidationChecks(
                glb_header_valid=False,
                json_chunk_valid=False,
                viewer_openable=False,
                coherent_scale=False,
                coherent_orientation=False,
                visible_texture=False,
                within_size_budget=False,
            ),
            issues=("Arquivo GLB ausente.",),
        )

    raw = glb_path.read_bytes()
    actual_size = len(raw)
    within_budget = 0 < actual_size <= max_bytes
    if not within_budget:
        issues.append(f"Tamanho do arquivo ({actual_size} bytes) excede limite máximo ({max_bytes} bytes).")

    glb_header_valid = False
    json_chunk_valid = False
    gltf_dict: dict[str, Any] = {}
    bin_chunk = b""

    if actual_size >= 20:
        magic, version, total_len = struct.unpack_from("<III", raw, 0)
        chunk0_len, chunk0_type = struct.unpack_from("<II", raw, 12)
        if magic == _GLTF_MAGIC and version == 2 and total_len == actual_size and chunk0_type == _JSON_CHUNK_TYPE:
            if 20 + chunk0_len <= actual_size:
                glb_header_valid = True
                try:
                    gltf_dict = json.loads(raw[20 : 20 + chunk0_len].decode("utf-8"))
                    json_chunk_valid = isinstance(gltf_dict, dict)
                except Exception:
                    issues.append("Chunk JSON do GLB inválido.")
                offset = 20 + chunk0_len
                if offset + 8 <= actual_size:
                    chunk1_len, chunk1_type = struct.unpack_from("<II", raw, offset)
                    if chunk1_type == _BIN_CHUNK_TYPE and offset + 8 + chunk1_len <= actual_size:
                        bin_chunk = raw[offset + 8 : offset + 8 + chunk1_len]
    if not glb_header_valid:
        issues.append("Cabeçalho binário GLB inválido.")

    meshes = gltf_dict.get("meshes") or []
    materials = gltf_dict.get("materials") or []
    textures = gltf_dict.get("textures") or []
    images = gltf_dict.get("images") or []
    buffer_views = gltf_dict.get("bufferViews") or []

    has_uv = False
    has_position = False
    for mesh in meshes:
        for prim in mesh.get("primitives") or []:
            attrs = prim.get("attributes") or {}
            if "POSITION" in attrs:
                has_position = True
            if "TEXCOORD_0" in attrs:
                has_uv = True

    if not has_position:
        issues.append("Geometria sem atributo POSITION.")
    if not has_uv:
        issues.append("Geometria sem coordenadas UV (TEXCOORD_0).")

    visible_texture = False
    if materials and textures and images:
        for mat in materials:
            pbr = mat.get("pbrMetallicRoughness") or {}
            if "baseColorTexture" in pbr:
                tex_idx = pbr["baseColorTexture"].get("index")
                if isinstance(tex_idx, int) and 0 <= tex_idx < len(textures):
                    tex_obj = textures[tex_idx]
                    src_idx = tex_obj.get("source")
                    if src_idx is None:
                        ext_basisu = (tex_obj.get("extensions") or {}).get("KHR_texture_basisu") or {}
                        src_idx = ext_basisu.get("source")
                    if isinstance(src_idx, int) and 0 <= src_idx < len(images):
                        img_obj = images[src_idx]
                        bv_idx = img_obj.get("bufferView")
                        if isinstance(bv_idx, int) and 0 <= bv_idx < len(buffer_views):
                            bv = buffer_views[bv_idx]
                            byte_off = int(bv.get("byteOffset", 0))
                            byte_len = int(bv.get("byteLength", 0))
                            if byte_len > 0 and byte_off + byte_len <= len(bin_chunk):
                                img_bytes = bin_chunk[byte_off : byte_off + byte_len]
                                if (
                                    img_bytes.startswith(_PNG_MAGIC)
                                    or img_bytes.startswith(_JPEG_MAGIC)
                                    or img_bytes.startswith(_KTX2_MAGIC)
                                    or img_bytes[:4] == b"RIFF"
                                ):
                                    visible_texture = True
    if not visible_texture:
        issues.append("Material sem textura visível ou buffer de imagem inválido.")

    coherent_scale = (
        0.05 <= dimensions.width_meters <= 1.0
        and 0.01 <= dimensions.height_meters <= 1.0
        and 0.05 <= dimensions.depth_meters <= 1.0
    )
    if not coherent_scale:
        issues.append("Escala fora dos limites coerentes de um prato em metros.")

    coherent_orientation = dimensions.centered_base_at_origin and dimensions.height_meters > 0.005
    if not coherent_orientation:
        issues.append("Orientação ou apoio da base na origem incoerente.")

    # Verify pygltflib can parse the binary cleanly too
    viewer_openable = False
    try:
        parsed = pygltflib.GLTF2().load_binary(str(glb_path))
        viewer_openable = len(parsed.meshes) > 0 and glb_header_valid and json_chunk_valid and has_position
    except Exception:
        issues.append("Falha ao abrir GLB com parser glTF2.")

    error_count = len(issues)
    return ModelValidationReport(
        valid=error_count == 0,
        validator_name="python-pygltflib",
        validator_version=str(getattr(pygltflib, "__version__", "1.16")),
        error_count=error_count,
        warning_count=0,
        checks=ModelValidationChecks(
            glb_header_valid=glb_header_valid,
            json_chunk_valid=json_chunk_valid,
            viewer_openable=viewer_openable,
            coherent_scale=coherent_scale,
            coherent_orientation=coherent_orientation,
            visible_texture=visible_texture,
            within_size_budget=within_budget,
        ),
        issues=tuple(issues),
    )


class NodeGlbPostProcessor:
    """Runs @gltf-transform (Meshopt/KTX2) + Khronos gltf-validator when configured, with Python validation."""

    def __init__(self, glb_tools_command: tuple[str, ...] | None = None) -> None:
        self._glb_tools_command = glb_tools_command

    def compress_and_validate(
        self,
        input_glb: Path,
        output_glb: Path,
        dimensions: ModelDimensions,
        config: PipelineConfig,
        *,
        max_texture_size_px: int,
        deadline_monotonic: float,
    ) -> tuple[ModelCompressionInfo, ModelValidationReport, dict[str, str]]:
        check_deadline(deadline_monotonic, "compress_export")
        tool_versions: dict[str, str] = {}

        if not self._glb_tools_command:
            shutil.copyfile(input_glb, output_glb)
            compression = ModelCompressionInfo(
                ktx2_applied=False,
                ktx2_requested=config.enable_ktx2,
                ktx2_reason="glb_tools_not_configured_fallback_png",
                meshopt_applied=False,
                meshopt_requested=config.enable_meshopt,
                meshopt_reason="glb_tools_not_configured_fallback_uncompressed",
            )
            report = inspect_glb_structure(output_glb, dimensions, config.hard_max_bytes)
            tool_versions[report.validator_name] = report.validator_version
            return compression, report, tool_versions

        remaining = max(5.0, deadline_monotonic - time.monotonic())
        cmd = [
            *self._glb_tools_command,
            "optimize-and-validate",
            "--input",
            str(input_glb),
            "--output",
            str(output_glb),
            "--max-texture-px",
            str(max_texture_size_px),
            "--max-bytes",
            str(config.hard_max_bytes),
        ]
        if config.enable_meshopt:
            cmd.append("--meshopt")
        if config.enable_ktx2:
            cmd.append("--ktx2")

        try:
            completed = subprocess.run(
                cmd,
                env=build_sanitized_subprocess_env(output_glb.parent, config.max_cpu_threads),
                capture_output=True,
                text=True,
                timeout=remaining,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise ProcessingTimeoutError("compress_export") from exc

        if completed.returncode != 0 or not output_glb.is_file():
            reason = sanitize_failure_reason(
                completed.stderr or completed.stdout,
                "Falha ao otimizar/validar o arquivo GLB.",
            )
            raise PartialStageError("glb_postprocess_failed", "compress_export", reason, retryable=False)

        try:
            payload = json.loads(completed.stdout.strip().splitlines()[-1])
        except Exception as exc:
            raise PartialStageError(
                "glb_postprocess_invalid_output",
                "compress_export",
                "Saída inválida do otimizador/validador GLB.",
                retryable=False,
            ) from exc

        for k, v in (payload.get("toolVersions") or {}).items():
            tool_versions[str(k)] = str(v)

        comp_raw = payload["compression"]
        compression = ModelCompressionInfo(
            ktx2_applied=bool(comp_raw["ktx2Applied"]),
            ktx2_requested=bool(comp_raw["ktx2Requested"]),
            ktx2_reason=str(comp_raw["ktx2Reason"]),
            meshopt_applied=bool(comp_raw["meshoptApplied"]),
            meshopt_requested=bool(comp_raw["meshoptRequested"]),
            meshopt_reason=str(comp_raw["meshoptReason"]),
        )

        # Combine Khronos gltf-validator result with physical bounds/orientation/texture check
        py_report = inspect_glb_structure(output_glb, dimensions, config.hard_max_bytes)
        node_val = payload["validation"]
        combined_issues = list(py_report.issues)
        for issue in node_val.get("issues") or []:
            text = str(issue)
            if text not in combined_issues:
                combined_issues.append(text)

        error_count = int(node_val.get("errorCount", 0)) + py_report.error_count
        warning_count = int(node_val.get("warningCount", 0)) + py_report.warning_count
        viewer_openable = bool(node_val.get("viewerOpenable", False)) and py_report.checks.viewer_openable
        valid = bool(node_val.get("valid", False)) and py_report.valid and viewer_openable

        merged_report = ModelValidationReport(
            valid=valid,
            validator_name=str(node_val.get("validatorName", "gltf-validator")),
            validator_version=str(node_val.get("validatorVersion", py_report.validator_version)),
            error_count=error_count,
            warning_count=warning_count,
            checks=ModelValidationChecks(
                glb_header_valid=py_report.checks.glb_header_valid,
                json_chunk_valid=py_report.checks.json_chunk_valid,
                viewer_openable=viewer_openable,
                coherent_scale=py_report.checks.coherent_scale,
                coherent_orientation=py_report.checks.coherent_orientation,
                visible_texture=py_report.checks.visible_texture,
                within_size_budget=py_report.checks.within_size_budget,
            ),
            issues=tuple(combined_issues[:50]),
        )
        return compression, merged_report, tool_versions
