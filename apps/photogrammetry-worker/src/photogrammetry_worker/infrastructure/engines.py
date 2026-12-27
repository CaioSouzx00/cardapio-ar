from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import time
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

from ..domain.errors import (
    EngineUnavailableError,
    PartialStageError,
    ProcessingTimeoutError,
    ResourceLimitError,
    sanitize_failure_reason,
)
from ..domain.models import PipelineConfig, RawMeshArtifact, StagedPhoto
from ..domain.ports import PhotogrammetryEngine
from .workspace import (
    build_posix_limit_preexec,
    build_sanitized_subprocess_env,
    check_deadline,
    enforce_memory_budget,
)


def _probe_version(cmd: list[str], fallback: str = "unknown") -> str:
    try:
        completed = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        raw = (completed.stdout or completed.stderr or "").strip().splitlines()
        return sanitize_failure_reason(raw[0], fallback)[:120] if raw else fallback
    except Exception:
        return fallback


def _run_step_command(
    cmd: list[str],
    *,
    work_dir: Path,
    config: PipelineConfig,
    deadline_monotonic: float,
    stage: str,
) -> None:
    remaining = max(1.0, deadline_monotonic - time.monotonic())
    check_deadline(deadline_monotonic, stage)
    enforce_memory_budget(config.max_memory_mb, stage)
    try:
        completed = subprocess.run(
            cmd,
            cwd=str(work_dir),
            env=build_sanitized_subprocess_env(work_dir, config.max_cpu_threads),
            capture_output=True,
            text=True,
            timeout=remaining,
            preexec_fn=build_posix_limit_preexec(config.max_memory_mb, int(remaining)),
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ProcessingTimeoutError(stage) from exc
    except MemoryError as exc:
        raise ResourceLimitError(
            "oom_killed",
            stage,
            "Memória insuficiente durante a reconstrução 3D.",
        ) from exc

    if completed.returncode in (137, -9):
        raise ResourceLimitError(
            "oom_killed",
            stage,
            "O processo de fotogrametria excedeu o limite de memória configurado.",
        )
    if completed.returncode != 0:
        detail = sanitize_failure_reason(
            completed.stderr or completed.stdout,
            f"Falha na execução de {cmd[0]} (código {completed.returncode}).",
        )
        raise PartialStageError("photogrammetry_failed", stage, detail, retryable=True)


class ColmapOpenMvsEngine:
    """Real SfM+MVS reconstruction adapter powered by COLMAP + OpenMVS CLIs."""

    engine_id = "colmap_openmvs"

    def __init__(self) -> None:
        self._colmap = shutil.which("colmap")
        self._iface = shutil.which("InterfaceCOLMAP")
        self._densify = shutil.which("DensifyPointCloud")
        self._reconstruct = shutil.which("ReconstructMesh")
        self._texture = shutil.which("TextureMesh")

    def _ensure_available(self) -> tuple[str, str, str, str, str]:
        missing = [
            name
            for name, path in (
                ("colmap", self._colmap),
                ("InterfaceCOLMAP", self._iface),
                ("DensifyPointCloud", self._densify),
                ("ReconstructMesh", self._reconstruct),
                ("TextureMesh", self._texture),
            )
            if not path
        ]
        if missing:
            raise EngineUnavailableError(
                f"Motor colmap_openmvs indisponível neste host; binários ausentes: {', '.join(missing)}."
            )
        return (
            self._colmap or "",
            self._iface or "",
            self._densify or "",
            self._reconstruct or "",
            self._texture or "",
        )

    def engine_version(self) -> str:
        colmap = self._colmap or "colmap"
        return _probe_version([colmap, "-h"], "colmap-unavailable")

    def tool_versions(self) -> dict[str, str]:
        return {
            "colmap": _probe_version([self._colmap, "-h"], "missing") if self._colmap else "missing",
            "openmvs_reconstruct": (
                _probe_version([self._reconstruct, "--version"], "missing")
                if self._reconstruct
                else "missing"
            ),
            "openmvs_texture": (
                _probe_version([self._texture, "--version"], "missing")
                if self._texture
                else "missing"
            ),
        }

    def reconstruct(
        self,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        deadline_monotonic: float,
    ) -> RawMeshArtifact:
        colmap, iface, densify, reconstruct, texture = self._ensure_available()
        photos_dir = staged_photos[0].local_path.parent
        sfm_dir = work_dir / "colmap"
        sparse_dir = sfm_dir / "sparse"
        dense_dir = work_dir / "openmvs"
        sfm_dir.mkdir(parents=True, exist_ok=True)
        sparse_dir.mkdir(parents=True, exist_ok=True)
        dense_dir.mkdir(parents=True, exist_ok=True)

        db_path = sfm_dir / "database.db"
        threads = str(config.max_cpu_threads)

        _run_step_command(
            [
                colmap,
                "feature_extractor",
                "--database_path",
                str(db_path),
                "--image_path",
                str(photos_dir),
                "--ImageReader.single_camera",
                "1",
                "--SiftExtraction.num_threads",
                threads,
            ],
            work_dir=sfm_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [
                colmap,
                "exhaustive_matcher",
                "--database_path",
                str(db_path),
                "--SiftMatching.num_threads",
                threads,
            ],
            work_dir=sfm_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [
                colmap,
                "mapper",
                "--database_path",
                str(db_path),
                "--image_path",
                str(photos_dir),
                "--output_path",
                str(sparse_dir),
                "--Mapper.num_threads",
                threads,
            ],
            work_dir=sfm_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        model_dir = sparse_dir / "0"
        if not model_dir.exists():
            raise PartialStageError(
                "photogrammetry_sparse_failed",
                "photogrammetry",
                "Não foi possível alinhar as câmeras na reconstrução esparsa.",
                retryable=False,
            )

        _run_step_command(
            [
                colmap,
                "image_undistorter",
                "--image_path",
                str(photos_dir),
                "--input_path",
                str(model_dir),
                "--output_path",
                str(dense_dir),
                "--output_type",
                "COLMAP",
            ],
            work_dir=dense_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [iface, "-i", "dense.mvs" if (dense_dir / "dense.mvs").exists() else str(dense_dir), "-o", "scene.mvs"],
            work_dir=dense_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [densify, "scene.mvs", "--max-threads", threads],
            work_dir=dense_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [reconstruct, "scene_dense.mvs", "--max-threads", threads],
            work_dir=dense_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        _run_step_command(
            [texture, "scene_dense_mesh.mvs", "--export-type", "obj", "--max-threads", threads],
            work_dir=dense_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )

        mesh_candidates = sorted(dense_dir.glob("*.obj")) + sorted(dense_dir.glob("*.ply"))
        if not mesh_candidates:
            raise PartialStageError(
                "photogrammetry_mesh_missing",
                "photogrammetry",
                "A reconstrução terminou sem gerar malha 3D.",
                retryable=False,
            )

        return RawMeshArtifact(
            mesh_path=mesh_candidates[0],
            texture_path=next(iter(sorted(dense_dir.glob("*.png"))), None),
            engine_id=self.engine_id,
            engine_version=self.engine_version(),
            tool_versions=self.tool_versions(),
            up_axis="Z",
        )


class MeshroomEngine:
    """Meshroom / AliceVision CLI reconstruction adapter."""

    engine_id = "meshroom"

    def __init__(self) -> None:
        self._bin = shutil.which("meshroom_batch")

    def engine_version(self) -> str:
        if not self._bin:
            return "meshroom-unavailable"
        return _probe_version([self._bin, "--help"], "meshroom")

    def tool_versions(self) -> dict[str, str]:
        return {"meshroom_batch": self.engine_version()}

    def reconstruct(
        self,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        deadline_monotonic: float,
    ) -> RawMeshArtifact:
        if not self._bin:
            raise EngineUnavailableError("Motor meshroom_batch indisponível neste host.")
        photos_dir = staged_photos[0].local_path.parent
        out_dir = work_dir / "meshroom_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        _run_step_command(
            [self._bin, "--input", str(photos_dir), "--output", str(out_dir)],
            work_dir=work_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        mesh_path = next(iter(sorted(out_dir.rglob("texturedMesh.obj"))), None)
        if not mesh_path:
            raise PartialStageError(
                "photogrammetry_mesh_missing",
                "photogrammetry",
                "Meshroom não produziu texturedMesh.obj.",
                retryable=False,
            )
        return RawMeshArtifact(
            mesh_path=mesh_path,
            texture_path=next(iter(sorted(mesh_path.parent.glob("*.png"))), None),
            engine_id=self.engine_id,
            engine_version=self.engine_version(),
            tool_versions=self.tool_versions(),
            up_axis="Y",
        )


class ExternalCommandEngine:
    """Adapter invoking an operator-configured CLI/container photogrammetry command."""

    engine_id = "external_command"

    def __init__(self, command_template: str | None = None) -> None:
        self._raw_cmd = (command_template or os.environ.get("PHOTOGRAMMETRY_EXTERNAL_CMD", "")).strip()

    def _parsed_parts(self) -> list[str]:
        if not self._raw_cmd:
            raise EngineUnavailableError(
                "Variável PHOTOGRAMMETRY_EXTERNAL_CMD não configurada para o motor external_command."
            )
        parts = shlex.split(self._raw_cmd)
        if not parts or not shutil.which(parts[0]):
            raise EngineUnavailableError("Executável de PHOTOGRAMMETRY_EXTERNAL_CMD não encontrado.")
        return parts

    def engine_version(self) -> str:
        return os.environ.get("PHOTOGRAMMETRY_EXTERNAL_VERSION", "external-cli-1.0")

    def tool_versions(self) -> dict[str, str]:
        return {"external_command": self.engine_version()}

    def reconstruct(
        self,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        deadline_monotonic: float,
    ) -> RawMeshArtifact:
        parts = self._parsed_parts()
        photos_dir = staged_photos[0].local_path.parent
        output_mesh = work_dir / "external_raw_mesh.obj"
        _run_step_command(
            [
                *parts,
                "--input-dir",
                str(photos_dir),
                "--output-mesh",
                str(output_mesh),
                "--threads",
                str(config.max_cpu_threads),
            ],
            work_dir=work_dir,
            config=config,
            deadline_monotonic=deadline_monotonic,
            stage="photogrammetry",
        )
        if not output_mesh.is_file():
            raise PartialStageError(
                "photogrammetry_mesh_missing",
                "photogrammetry",
                "Comando externo não gerou a malha esperada.",
                retryable=False,
            )
        return RawMeshArtifact(
            mesh_path=output_mesh,
            texture_path=None,
            engine_id=self.engine_id,
            engine_version=self.engine_version(),
            tool_versions=self.tool_versions(),
            up_axis="Y",
        )


class ReferenceFixtureEngine:
    """Deterministic reconstruction fixture ONLY for automated test harnesses."""

    engine_id = "test_fixture"

    def __init__(self, *, subdivisions: int = 5, spurious_components: int = 2) -> None:
        self._subdivisions = subdivisions
        self._spurious_components = spurious_components

    def engine_version(self) -> str:
        return "test-fixture-1.0.0"

    def tool_versions(self) -> dict[str, str]:
        return {"test_fixture": self.engine_version()}

    def reconstruct(
        self,
        staged_photos: list[StagedPhoto],
        work_dir: Path,
        config: PipelineConfig,
        deadline_monotonic: float,
    ) -> RawMeshArtifact:
        check_deadline(deadline_monotonic, "photogrammetry")
        enforce_memory_budget(config.max_memory_mb, "photogrammetry")

        # Sample average palette from actual staged photos to produce realistic food vertex colors.
        sampled_colors: list[np.ndarray] = []
        for staged in staged_photos[:4]:
            with Image.open(staged.local_path) as img:
                rgb = np.asarray(img.convert("RGB").resize((16, 16)), dtype=np.float32)
                sampled_colors.append(rgb.mean(axis=(0, 1)))
        base_food_rgb = np.mean(sampled_colors, axis=0) if sampled_colors else np.array([185.0, 110.0, 62.0])

        # Build a realistic high-poly ceramic plate + food mound + deliberate spurious noise islands
        # in arbitrary scale (2.8x) and Z-up orientation so Steps 3-5 are exercised for real.
        plate = trimesh.creation.cylinder(radius=0.38, height=0.04, sections=max(32, self._subdivisions * 16))
        plate.apply_translation([0.0, 0.0, 0.02])
        plate.visual.vertex_colors = np.tile(np.array([238, 236, 230, 255], dtype=np.uint8), (len(plate.vertices), 1))

        food = trimesh.creation.icosphere(subdivisions=self._subdivisions, radius=0.22)
        food.vertices[:, 2] *= 0.42
        # Add subtle organic displacement
        z_bump = 0.02 * np.sin(food.vertices[:, 0] * 18.0) * np.cos(food.vertices[:, 1] * 18.0)
        food.vertices[:, 2] += z_bump + 0.08
        food_rgba = np.zeros((len(food.vertices), 4), dtype=np.uint8)
        variation = (
            18.0 * np.sin(food.vertices[:, 0] * 25.0)
            + 12.0 * np.cos(food.vertices[:, 1] * 25.0)
        )
        for ch in range(3):
            food_rgba[:, ch] = np.clip(base_food_rgb[ch] + variation, 20, 245).astype(np.uint8)
        food_rgba[:, 3] = 255
        food.visual.vertex_colors = food_rgba

        parts = [plate, food]
        for idx in range(self._spurious_components):
            outlier = trimesh.creation.icosphere(subdivisions=1, radius=0.015)
            outlier.apply_translation([1.4 + idx * 0.4, -0.8, 0.6])
            outlier.visual.vertex_colors = np.tile(np.array([90, 90, 90, 255], dtype=np.uint8), (len(outlier.vertices), 1))
            parts.append(outlier)

        combined = trimesh.util.concatenate(parts)
        raw_path = work_dir / "raw_reconstruction.ply"
        combined.export(raw_path)

        return RawMeshArtifact(
            mesh_path=raw_path,
            texture_path=None,
            engine_id=self.engine_id,
            engine_version=self.engine_version(),
            tool_versions=self.tool_versions(),
            up_axis="Z",
        )


def resolve_engine(engine_id: str, *, allow_test_fixture: bool = False) -> PhotogrammetryEngine:
    if engine_id == "colmap_openmvs":
        return ColmapOpenMvsEngine()
    if engine_id == "meshroom":
        return MeshroomEngine()
    if engine_id == "external_command":
        return ExternalCommandEngine()
    if engine_id == "test_fixture":
        if not allow_test_fixture and os.environ.get("PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE") != "1":
            raise EngineUnavailableError(
                "Motor test_fixture não é permitido em execução de produção."
            )
        return ReferenceFixtureEngine()
    raise EngineUnavailableError(f"Motor de fotogrametria desconhecido: {engine_id}.")
