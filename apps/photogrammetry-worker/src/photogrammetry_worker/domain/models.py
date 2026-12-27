from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

MODEL_TARGET_MAX_BYTES = 10 * 1024 * 1024
MODEL_HARD_MAX_BYTES = 12 * 1024 * 1024


@dataclass(frozen=True)
class InputPhoto:
    slot_key: str
    angle_group: Literal["ring_low", "ring_high", "top"]
    storage_key: str
    sha256_hex: str
    byte_size: int
    width: int
    height: int


@dataclass(frozen=True)
class PipelineConfig:
    engine: Literal["colmap_openmvs", "meshroom", "external_command", "test_fixture"]
    target_max_bytes: int = MODEL_TARGET_MAX_BYTES
    hard_max_bytes: int = MODEL_HARD_MAX_BYTES
    target_triangles: int = 35_000
    max_texture_size_px: int = 1024
    enable_ktx2: bool = True
    enable_meshopt: bool = True
    timeout_seconds: int = 300
    max_memory_mb: int = 2048
    max_cpu_threads: int = 4

    def to_contract_dict(self) -> dict[str, object]:
        return {
            "engine": self.engine,
            "targetMaxBytes": self.target_max_bytes,
            "hardMaxBytes": self.hard_max_bytes,
            "targetTriangles": self.target_triangles,
            "maxTextureSizePx": self.max_texture_size_px,
            "enableKtx2": self.enable_ktx2,
            "enableMeshopt": self.enable_meshopt,
            "timeoutSeconds": self.timeout_seconds,
            "maxMemoryMb": self.max_memory_mb,
            "maxCpuThreads": self.max_cpu_threads,
        }


@dataclass(frozen=True)
class WorkerInputManifest:
    job_id: str
    capture_id: str
    dish_id: str
    restaurant_id: str
    protocol_version: Literal["v1"]
    artifact_version: int
    photo_storage_dir: Path
    artifact_output_path: Path
    temp_work_root: Path
    photos: tuple[InputPhoto, ...]
    pipeline_config: PipelineConfig
    glb_tools_command: tuple[str, ...] | None = None


@dataclass(frozen=True)
class StagedPhoto:
    photo: InputPhoto
    local_path: Path


@dataclass(frozen=True)
class RawMeshArtifact:
    mesh_path: Path
    texture_path: Path | None
    engine_id: str
    engine_version: str
    tool_versions: dict[str, str]
    up_axis: Literal["Y", "Z"] = "Y"


@dataclass(frozen=True)
class ModelDimensions:
    width_meters: float
    height_meters: float
    depth_meters: float
    min_xyz: tuple[float, float, float]
    max_xyz: tuple[float, float, float]
    centered_base_at_origin: bool

    def to_contract_dict(self) -> dict[str, object]:
        return {
            "widthMeters": round(self.width_meters, 5),
            "heightMeters": round(self.height_meters, 5),
            "depthMeters": round(self.depth_meters, 5),
            "min": [round(v, 5) for v in self.min_xyz],
            "max": [round(v, 5) for v in self.max_xyz],
            "centeredBaseAtOrigin": self.centered_base_at_origin,
        }


@dataclass(frozen=True)
class ProcessedMeshResult:
    glb_path: Path
    dimensions: ModelDimensions
    original_triangle_count: int
    triangle_count: int
    vertex_count: int
    mesh_count: int
    material_count: int
    texture_count: int
    texture_max_resolution_px: int
    has_uvs: bool
    has_textures: bool
    component_count_before_cleanup: int
    component_count_after_cleanup: int
    tool_versions: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class ModelCompressionInfo:
    ktx2_applied: bool
    ktx2_requested: bool
    ktx2_reason: str
    meshopt_applied: bool
    meshopt_requested: bool
    meshopt_reason: str

    def to_contract_dict(self) -> dict[str, object]:
        return {
            "ktx2Applied": self.ktx2_applied,
            "ktx2Requested": self.ktx2_requested,
            "ktx2Reason": self.ktx2_reason[:200],
            "meshoptApplied": self.meshopt_applied,
            "meshoptRequested": self.meshopt_requested,
            "meshoptReason": self.meshopt_reason[:200],
        }


@dataclass(frozen=True)
class ModelValidationChecks:
    glb_header_valid: bool
    json_chunk_valid: bool
    viewer_openable: bool
    coherent_scale: bool
    coherent_orientation: bool
    visible_texture: bool
    within_size_budget: bool


@dataclass(frozen=True)
class ModelValidationReport:
    valid: bool
    validator_name: str
    validator_version: str
    error_count: int
    warning_count: int
    checks: ModelValidationChecks
    issues: tuple[str, ...]

    def to_contract_dict(self) -> dict[str, object]:
        return {
            "valid": self.valid,
            "validatorName": self.validator_name,
            "validatorVersion": self.validator_version,
            "errorCount": self.error_count,
            "warningCount": self.warning_count,
            "checks": {
                "glbHeaderValid": self.checks.glb_header_valid,
                "jsonChunkValid": self.checks.json_chunk_valid,
                "viewerOpenable": self.checks.viewer_openable,
                "coherentScale": self.checks.coherent_scale,
                "coherentOrientation": self.checks.coherent_orientation,
                "visibleTexture": self.checks.visible_texture,
                "withinSizeBudget": self.checks.within_size_budget,
            },
            "issues": [issue[:300] for issue in self.issues[:50]],
        }


@dataclass(frozen=True)
class ModelQualityMetrics:
    byte_size: int
    target_max_bytes: int
    hard_max_bytes: int
    within_target_budget: bool
    quality_tolerance_used: bool
    quality_proof_summary: str | None
    triangle_count: int
    original_triangle_count: int
    vertex_count: int
    mesh_count: int
    material_count: int
    texture_count: int
    texture_max_resolution_px: int
    has_uvs: bool
    has_textures: bool
    component_count_before_cleanup: int
    component_count_after_cleanup: int

    def to_contract_dict(self) -> dict[str, object]:
        return {
            "byteSize": self.byte_size,
            "targetMaxBytes": self.target_max_bytes,
            "hardMaxBytes": self.hard_max_bytes,
            "withinTargetBudget": self.within_target_budget,
            "qualityToleranceUsed": self.quality_tolerance_used,
            "qualityProofSummary": (
                self.quality_proof_summary[:400] if self.quality_proof_summary else None
            ),
            "triangleCount": self.triangle_count,
            "originalTriangleCount": self.original_triangle_count,
            "vertexCount": self.vertex_count,
            "meshCount": self.mesh_count,
            "materialCount": self.material_count,
            "textureCount": self.texture_count,
            "textureMaxResolutionPx": self.texture_max_resolution_px,
            "hasUvs": self.has_uvs,
            "hasTextures": self.has_textures,
            "componentCountBeforeCleanup": self.component_count_before_cleanup,
            "componentCountAfterCleanup": self.component_count_after_cleanup,
        }
