from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest
import trimesh
from PIL import Image

from photogrammetry_worker.application.pipeline import PhotogrammetryPipeline
from photogrammetry_worker.domain.errors import EngineUnavailableError, PartialStageError
from photogrammetry_worker.domain.models import (
    InputPhoto,
    ModelCompressionInfo,
    ModelDimensions,
    ModelValidationChecks,
    ModelValidationReport,
    PipelineConfig,
    RawMeshArtifact,
    StagedPhoto,
    WorkerInputManifest,
)
from photogrammetry_worker.infrastructure.engines import ReferenceFixtureEngine, resolve_engine
from photogrammetry_worker.infrastructure.glb_postprocessor import NodeGlbPostProcessor
from photogrammetry_worker.infrastructure.mesh_processor import TrimeshMobileOptimizer
from photogrammetry_worker.infrastructure.storage import (
    LocalImmutableArtifactStore,
    LocalPhotoStorageClient,
    sha256_file,
)


def _required_slots() -> list[tuple[str, str]]:
    slots: list[tuple[str, str]] = []
    for idx in range(1, 13):
        slots.append((f"ring_low_{idx:02d}", "ring_low"))
    for idx in range(1, 7):
        slots.append((f"ring_high_{idx:02d}", "ring_high"))
    for idx in range(1, 3):
        slots.append((f"top_{idx:02d}", "top"))
    return slots


def _create_valid_capture_photos(storage_dir: Path) -> tuple[InputPhoto, ...]:
    storage_dir.mkdir(parents=True, exist_ok=True)
    # Create one crisp JPEG in memory and copy/vary bytes per slot for speed
    photos: list[InputPhoto] = []
    for idx, (slot_key, group) in enumerate(_required_slots()):
        key = f"00000000-0000-4000-8000-{idx + 1:012d}.jpg"
        path = storage_dir / key
        img = Image.new("RGB", (1280, 720), color=(180 + (idx % 40), 110, 65))
        img.save(path, format="JPEG", quality=85)
        digest, byte_size = sha256_file(path)
        photos.append(
            InputPhoto(
                slot_key=slot_key,
                angle_group=group,  # type: ignore[arg-type]
                storage_key=key,
                sha256_hex=digest,
                byte_size=byte_size,
                width=1280,
                height=720,
            )
        )
    return tuple(photos)


def _make_manifest(
    tmp_path: Path,
    photos: tuple[InputPhoto, ...],
    *,
    artifact_version: int = 1,
    config: PipelineConfig | None = None,
) -> WorkerInputManifest:
    out_name = f"{uuid.uuid4()}.glb"
    return WorkerInputManifest(
        job_id="77777777-7777-4777-8777-000000000001",
        capture_id="55555555-5555-4555-8555-000000000001",
        dish_id="33333333-3333-4333-8333-000000000001",
        restaurant_id="11111111-1111-4111-8111-111111111111",
        protocol_version="v1",
        artifact_version=artifact_version,
        photo_storage_dir=tmp_path / "photos_storage",
        artifact_output_path=tmp_path / "models_storage" / out_name,
        temp_work_root=tmp_path / "isolated_tmp",
        photos=photos,
        pipeline_config=config
        or PipelineConfig(
            engine="test_fixture",
            target_triangles=3_000,
            max_texture_size_px=512,
            enable_ktx2=True,
            enable_meshopt=True,
            timeout_seconds=60,
            max_memory_mb=2048,
            max_cpu_threads=2,
        ),
    )


def test_end_to_end_pipeline_cleans_mesh_decimates_bakes_uv_and_stores_immutable_glb(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    photos = _create_valid_capture_photos(tmp_path / "photos_storage")
    manifest = _make_manifest(tmp_path, photos)

    pipeline = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest.photo_storage_dir),
        engine=ReferenceFixtureEngine(subdivisions=5, spurious_components=2),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=NodeGlbPostProcessor(None),
        artifact_store=LocalImmutableArtifactStore(),
    )

    result = pipeline.run(manifest)
    assert result["status"] == "succeeded"
    assert result["eligibleForPublish"] is True
    assert manifest.artifact_output_path.is_file()

    captured = capsys.readouterr()
    stage_events = [
        json.loads(line)
        for line in captured.err.splitlines()
        if line.strip().startswith("{")
    ]
    changed = [e for e in stage_events if e.get("event") == "photogrammetry.stage_changed"]
    assert any(e.get("stage") == "ingest" and e.get("progressPercent") == 100 and e.get("jobId") == manifest.job_id for e in changed)
    assert any(e.get("stage") == "photogrammetry" and e.get("progressPercent") is None and e.get("jobId") == manifest.job_id for e in changed)
    assert any(e.get("stage") == "store" and e.get("progressPercent") is None and e.get("jobId") == manifest.job_id for e in changed)

    metrics = result["qualityMetrics"]
    assert isinstance(metrics, dict)
    assert metrics["componentCountBeforeCleanup"] == 4
    assert metrics["componentCountAfterCleanup"] == 2
    assert metrics["originalTriangleCount"] > 10_000
    assert metrics["triangleCount"] <= 3_500
    assert metrics["hasUvs"] is True
    assert metrics["hasTextures"] is True
    assert metrics["withinTargetBudget"] is True

    dims = result["dimensions"]
    assert isinstance(dims, dict)
    assert dims["centeredBaseAtOrigin"] is True
    assert 0.10 <= float(dims["widthMeters"]) <= 0.50
    assert float(dims["min"][1]) == pytest.approx(0.0, abs=1e-4)

    validation = result["validationReport"]
    assert isinstance(validation, dict)
    assert validation["valid"] is True
    assert validation["checks"]["viewerOpenable"] is True
    assert validation["checks"]["coherentScale"] is True
    assert validation["checks"]["coherentOrientation"] is True
    assert validation["checks"]["visibleTexture"] is True

    # Isolated temporary workspace must be completely removed after completion
    assert list(manifest.temp_work_root.iterdir()) == []

    # Reprocessing into the same path is blocked by immutability; new version path succeeds
    with pytest.raises(PartialStageError) as exc_info:
        LocalImmutableArtifactStore().store_immutable(
            manifest.artifact_output_path,
            manifest.artifact_output_path,
        )
    assert exc_info.value.code == "artifact_already_exists"

    manifest_v2 = _make_manifest(tmp_path, photos, artifact_version=2)
    result_v2 = pipeline.run(manifest_v2)
    assert result_v2["status"] == "succeeded"
    assert manifest.artifact_output_path.is_file()
    assert manifest_v2.artifact_output_path.is_file()
    assert manifest.artifact_output_path != manifest_v2.artifact_output_path


def test_invalid_inputs_fail_with_legible_reason_and_clean_workspace(tmp_path: Path) -> None:
    photos = _create_valid_capture_photos(tmp_path / "photos_storage")
    # Corrupt one photo after hashing so checksum fails
    corrupted_key = photos[0].storage_key
    (tmp_path / "photos_storage" / corrupted_key).write_bytes(b"tampered-bytes")

    manifest = _make_manifest(tmp_path, photos)
    pipeline = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest.photo_storage_dir),
        engine=ReferenceFixtureEngine(),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=NodeGlbPostProcessor(None),
        artifact_store=LocalImmutableArtifactStore(),
    )

    result = pipeline.run(manifest)
    assert result["status"] == "failed"
    assert result["stage"] == "ingest"
    assert result["failureCode"] in {"photo_size_mismatch", "photo_checksum_mismatch"}
    assert result["retryable"] is False
    assert not manifest.artifact_output_path.exists()
    assert list(manifest.temp_work_root.iterdir()) == []


def test_timeout_and_partial_failure_clean_temporary_workspace(tmp_path: Path) -> None:
    photos = _create_valid_capture_photos(tmp_path / "photos_storage")
    manifest = _make_manifest(
        tmp_path,
        photos,
        config=PipelineConfig(engine="test_fixture", timeout_seconds=1),
    )

    class SlowFailingEngine:
        engine_id = "test_fixture"

        def engine_version(self) -> str:
            return "slow-1.0"

        def tool_versions(self) -> dict[str, str]:
            return {"slow": "1.0"}

        def reconstruct(
            self,
            staged_photos: list[StagedPhoto],
            work_dir: Path,
            config: PipelineConfig,
            deadline_monotonic: float,
        ) -> RawMeshArtifact:
            (work_dir / "partial_intermediate.bin").write_bytes(b"partial-data")
            time.sleep(1.2)
            raise AssertionError("Should be aborted by deadline")

    pipeline = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest.photo_storage_dir),
        engine=SlowFailingEngine(),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=NodeGlbPostProcessor(None),
        artifact_store=LocalImmutableArtifactStore(),
    )
    # Wait until deadline passes inside pipeline
    result = pipeline.run(manifest)
    assert result["status"] == "failed"
    assert result["failureCode"] in {"processing_timeout", "unexpected_worker_error"}
    assert list(manifest.temp_work_root.iterdir()) == []

    # Explicit partial stage failure also cleans workspace
    class PartialCrashEngine:
        engine_id = "test_fixture"

        def engine_version(self) -> str:
            return "partial-1.0"

        def tool_versions(self) -> dict[str, str]:
            return {"partial": "1.0"}

        def reconstruct(
            self,
            staged_photos: list[StagedPhoto],
            work_dir: Path,
            config: PipelineConfig,
            deadline_monotonic: float,
        ) -> RawMeshArtifact:
            (work_dir / "partial_dense.ply").write_bytes(b"partial")
            raise PartialStageError("photogrammetry_sparse_failed", "photogrammetry", "Falha parcial.")

    manifest_partial = _make_manifest(tmp_path, photos)
    pipeline_partial = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest_partial.photo_storage_dir),
        engine=PartialCrashEngine(),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=NodeGlbPostProcessor(None),
        artifact_store=LocalImmutableArtifactStore(),
    )
    partial_result = pipeline_partial.run(manifest_partial)
    assert partial_result["status"] == "failed"
    assert partial_result["failureCode"] == "photogrammetry_sparse_failed"
    assert list(manifest_partial.temp_work_root.iterdir()) == []


def test_resource_limit_oom_and_memory_budget_are_handled_and_cleaned(tmp_path: Path) -> None:
    photos = _create_valid_capture_photos(tmp_path / "photos_storage")
    # 1 MB budget is immediately exceeded by Python process RSS
    manifest = _make_manifest(
        tmp_path,
        photos,
        config=PipelineConfig(engine="test_fixture", max_memory_mb=1),
    )
    pipeline = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest.photo_storage_dir),
        engine=ReferenceFixtureEngine(),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=NodeGlbPostProcessor(None),
        artifact_store=LocalImmutableArtifactStore(),
    )
    result = pipeline.run(manifest)
    assert result["status"] == "failed"
    assert result["failureCode"] == "resource_limit_exceeded"
    assert result["retryable"] is False
    assert list(manifest.temp_work_root.iterdir()) == []


def test_size_budget_tolerance_and_oversized_rejection(tmp_path: Path) -> None:
    photos = _create_valid_capture_photos(tmp_path / "photos_storage")

    class FixedSizePostProcessor:
        def __init__(self, target_bytes: int) -> None:
            self._target_bytes = target_bytes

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
            output_glb.write_bytes(b"glTF" + b"\x00" * (self._target_bytes - 4))
            within = self._target_bytes <= config.hard_max_bytes
            return (
                ModelCompressionInfo(False, True, "fallback", False, True, "fallback"),
                ModelValidationReport(
                    valid=within,
                    validator_name="test-validator",
                    validator_version="1.0",
                    error_count=0 if within else 1,
                    warning_count=0,
                    checks=ModelValidationChecks(
                        True, True, within, True, True, True, within
                    ),
                    issues=() if within else ("Excedeu limite máximo.",),
                ),
                {"test-validator": "1.0"},
            )

    # Tolerance pass: target=100KB, hard=250KB, actual=180KB -> allowed with quality proof
    manifest_tol = _make_manifest(
        tmp_path,
        photos,
        config=PipelineConfig(
            engine="test_fixture",
            target_max_bytes=100_000,
            hard_max_bytes=250_000,
            target_triangles=1_000,
            max_texture_size_px=512,
        ),
    )
    res_tol = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest_tol.photo_storage_dir),
        engine=ReferenceFixtureEngine(subdivisions=3, spurious_components=1),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=FixedSizePostProcessor(180_000),
        artifact_store=LocalImmutableArtifactStore(),
    ).run(manifest_tol)
    assert res_tol["status"] == "succeeded"
    assert res_tol["qualityMetrics"]["withinTargetBudget"] is False
    assert res_tol["qualityMetrics"]["qualityToleranceUsed"] is True
    assert res_tol["qualityMetrics"]["qualityProofSummary"] is not None

    # Exceeding hard limit rejects publication
    manifest_over = _make_manifest(
        tmp_path,
        photos,
        config=PipelineConfig(
            engine="test_fixture",
            target_max_bytes=100_000,
            hard_max_bytes=200_000,
            target_triangles=1_000,
            max_texture_size_px=512,
        ),
    )
    res_over = PhotogrammetryPipeline(
        storage_client=LocalPhotoStorageClient(manifest_over.photo_storage_dir),
        engine=ReferenceFixtureEngine(subdivisions=3, spurious_components=1),
        mesh_optimizer=TrimeshMobileOptimizer(),
        post_processor=FixedSizePostProcessor(250_000),
        artifact_store=LocalImmutableArtifactStore(),
    ).run(manifest_over)
    assert res_over["status"] == "failed"
    assert res_over["failureCode"] == "model_size_budget_exceeded"
    assert not manifest_over.artifact_output_path.exists()


def test_production_engine_guard_and_cli_rejection_for_invalid_json(tmp_path: Path) -> None:
    with pytest.raises(EngineUnavailableError):
        resolve_engine("test_fixture", allow_test_fixture=False)

    proc = subprocess.run(
        [sys.executable, "-m", "photogrammetry_worker"],
        input="{not-valid-json",
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 2
    parsed = json.loads(proc.stdout.strip().splitlines()[-1])
    assert parsed["status"] == "failed"
    assert parsed["failureCode"] == "invalid_job_payload"
