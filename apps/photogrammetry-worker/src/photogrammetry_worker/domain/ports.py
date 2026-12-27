from __future__ import annotations

from pathlib import Path
from typing import Protocol

from .models import (
    InputPhoto,
    ModelCompressionInfo,
    ModelDimensions,
    ModelValidationReport,
    PipelineConfig,
    ProcessedMeshResult,
    RawMeshArtifact,
    StagedPhoto,
)


class PhotoStorageClient(Protocol):
    """Port for fetching sanitized capture photos into an isolated job workspace."""

    def fetch_to_workspace(
        self,
        photos: tuple[InputPhoto, ...],
        dest_dir: Path,
    ) -> list[StagedPhoto]: ...


class PhotogrammetryEngine(Protocol):
    """Port for pluggable 3D reconstruction engines."""

    engine_id: str

    def engine_version(self) -> str: ...

    def tool_versions(self) -> dict[str, str]: ...

    def reconstruct(
        self,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        deadline_monotonic: float,
    ) -> RawMeshArtifact: ...


class MeshOptimizerPort(Protocol):
    """Port for mesh cleanup, normalization, decimation, UV unwrapping, and baking."""

    def optimize_to_glb(
        self,
        raw_mesh: RawMeshArtifact,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        *,
        max_texture_size_px: int,
        target_triangles: int,
        deadline_monotonic: float,
    ) -> ProcessedMeshResult: ...


class GlbPostProcessorPort(Protocol):
    """Port for GLB compression (KTX2/Meshopt) and structural/viewer validation."""

    def compress_and_validate(
        self,
        input_glb: Path,
        output_glb: Path,
        dimensions: ModelDimensions,
        config: PipelineConfig,
        *,
        max_texture_size_px: int,
        deadline_monotonic: float,
    ) -> tuple[ModelCompressionInfo, ModelValidationReport, dict[str, str]]: ...


class ArtifactStore(Protocol):
    """Port for writing immutable versioned GLB artifacts."""

    def store_immutable(self, source_glb: Path, target_glb_path: Path) -> tuple[str, int]: ...
