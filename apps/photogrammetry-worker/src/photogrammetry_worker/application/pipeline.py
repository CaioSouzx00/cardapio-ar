from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Callable

from opentelemetry import trace

from .. import PIPELINE_VERSION
from ..domain.errors import (
    PipelineError,
    ResourceLimitError,
    ValidationFailedError,
    sanitize_failure_reason,
)
from ..domain.models import (
    ModelQualityMetrics,
    PipelineConfig,
    WorkerInputManifest,
)
from ..domain.ports import (
    ArtifactStore,
    GlbPostProcessorPort,
    MeshOptimizerPort,
    PhotoStorageClient,
    PhotogrammetryEngine,
)
from . import __name__ as _app_name  # noqa: F401
from ..infrastructure.workspace import IsolatedJobWorkspace, check_deadline, enforce_memory_budget


def _emit_telemetry(event: str, **fields: object) -> None:
    payload = {"event": event, **fields}
    print(json.dumps(payload, ensure_ascii=False), file=sys.stderr, flush=True)


def _elapsed_ms(start: float) -> int:
    return max(0, int(round((time.monotonic() - start) * 1000)))


class PhotogrammetryPipeline:
    """Deterministic, stage-tracked pipeline converting accepted capture photos into validated GLB."""

    def __init__(
        self,
        *,
        storage_client: PhotoStorageClient,
        engine: PhotogrammetryEngine,
        mesh_optimizer: MeshOptimizerPort,
        post_processor: GlbPostProcessorPort,
        artifact_store: ArtifactStore,
        workspace_factory: Callable[[Path, str], IsolatedJobWorkspace] = IsolatedJobWorkspace,
    ) -> None:
        self._storage_client = storage_client
        self._engine = engine
        self._mesh_optimizer = mesh_optimizer
        self._post_processor = post_processor
        self._artifact_store = artifact_store
        self._workspace_factory = workspace_factory

    def run(self, manifest: WorkerInputManifest) -> dict[str, object]:
        config: PipelineConfig = manifest.pipeline_config
        overall_start = time.monotonic()
        deadline = overall_start + float(config.timeout_seconds)
        stage_durations: dict[str, int] = {}
        tracer = trace.get_tracer("cardapio-photogrammetry-worker")
        current_stage = "ingest"
        tool_versions: dict[str, str] = dict(self._engine.tool_versions())
        engine_version = self._engine.engine_version()

        _emit_telemetry(
            "photogrammetry.pipeline_started",
            jobId=manifest.job_id,
            captureId=manifest.capture_id,
            dishId=manifest.dish_id,
            artifactVersion=manifest.artifact_version,
            pipelineVersion=PIPELINE_VERSION,
            engine=config.engine,
        )

        try:
            with self._workspace_factory(manifest.temp_work_root, manifest.job_id) as job_dir:
                photos_dir = job_dir / "photos"
                work_dir = job_dir / "work"

                # Stage 1: isolated photo fetch & integrity verification
                stage_start = time.monotonic()
                check_deadline(deadline, current_stage)
                enforce_memory_budget(config.max_memory_mb, current_stage)
                total_photos = len(manifest.photos)
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage="ingest",
                    progressPercent=0 if total_photos > 0 else None,
                )
                step_stride = max(1, total_photos // 4) if total_photos > 0 else 1

                def _on_ingest_progress(completed: int, total: int) -> None:
                    if total <= 0:
                        return
                    if completed == total or completed % step_stride == 0:
                        _emit_telemetry(
                            "photogrammetry.stage_changed",
                            jobId=manifest.job_id,
                            stage="ingest",
                            progressPercent=int(round((completed / total) * 100)),
                        )

                with tracer.start_as_current_span("photogrammetry.storage.read"):
                    try:
                        staged_photos = self._storage_client.fetch_to_workspace(
                            manifest.photos,
                            photos_dir,
                            on_progress=_on_ingest_progress,
                        )
                    except TypeError:
                        staged_photos = self._storage_client.fetch_to_workspace(
                            manifest.photos,
                            photos_dir,
                        )
                stage_durations["ingest"] = _elapsed_ms(stage_start)

                # Stage 2: photogrammetry reconstruction
                current_stage = "photogrammetry"
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage=current_stage,
                    progressPercent=None,
                )
                stage_start = time.monotonic()
                with tracer.start_as_current_span("photogrammetry.reconstruct"):
                    raw_mesh = self._engine.reconstruct(staged_photos, work_dir, config, deadline)
                engine_version = raw_mesh.engine_version
                tool_versions.update(raw_mesh.tool_versions)
                stage_durations["photogrammetry"] = _elapsed_ms(stage_start)

                # Stage 3-5: mesh cleanup, decimation, UV/texture generation + export + optimization
                current_stage = "mesh_optimize"
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage=current_stage,
                    progressPercent=None,
                )
                stage_start = time.monotonic()
                with tracer.start_as_current_span("photogrammetry.mesh_optimize"):
                    processed = self._mesh_optimizer.optimize_to_glb(
                        raw_mesh,
                        staged_photos,
                        work_dir,
                        config,
                        max_texture_size_px=config.max_texture_size_px,
                        target_triangles=config.target_triangles,
                        deadline_monotonic=deadline,
                    )
                tool_versions.update(processed.tool_versions)
                stage_durations["mesh_optimize"] = _elapsed_ms(stage_start)

                current_stage = "compress_export"
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage=current_stage,
                    progressPercent=None,
                )
                stage_start = time.monotonic()
                final_glb = work_dir / "final_mobile.glb"
                with tracer.start_as_current_span("photogrammetry.compress_export"):
                    compression, validation, post_tools = self._post_processor.compress_and_validate(
                        processed.glb_path,
                        final_glb,
                        processed.dimensions,
                        config,
                        max_texture_size_px=config.max_texture_size_px,
                        deadline_monotonic=deadline,
                    )
                tool_versions.update(post_tools)
                byte_size = int(final_glb.stat().st_size) if final_glb.is_file() else 0

                # Step 7 adaptive refinement pass if > target_max_bytes (10 MB) and room to optimize
                if byte_size > config.target_max_bytes and config.max_texture_size_px > 512:
                    reduced_tex = max(512, config.max_texture_size_px // 2)
                    reduced_tris = max(12_000, int(config.target_triangles * 0.7))
                    _emit_telemetry(
                        "photogrammetry.size_refinement_pass",
                        jobId=manifest.job_id,
                        previousBytes=byte_size,
                        targetMaxBytes=config.target_max_bytes,
                        reducedTexturePx=reduced_tex,
                        reducedTriangles=reduced_tris,
                    )
                    with tracer.start_as_current_span("photogrammetry.mesh_refinement"):
                        processed = self._mesh_optimizer.optimize_to_glb(
                            raw_mesh,
                            staged_photos,
                            work_dir,
                            config,
                            max_texture_size_px=reduced_tex,
                            target_triangles=reduced_tris,
                            deadline_monotonic=deadline,
                        )
                    final_glb_v2 = work_dir / "final_mobile_v2.glb"
                    with tracer.start_as_current_span("photogrammetry.compress_export_refinement"):
                        compression, validation, post_tools = self._post_processor.compress_and_validate(
                            processed.glb_path,
                            final_glb_v2,
                            processed.dimensions,
                            config,
                            max_texture_size_px=reduced_tex,
                            deadline_monotonic=deadline,
                        )
                    tool_versions.update(post_tools)
                    final_glb = final_glb_v2
                    byte_size = int(final_glb.stat().st_size) if final_glb.is_file() else 0

                stage_durations["compress_export"] = _elapsed_ms(stage_start)

                # Stage 6-7: strict validation & size/quality gate
                current_stage = "validate"
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage=current_stage,
                    progressPercent=None,
                )
                stage_start = time.monotonic()
                check_deadline(deadline, current_stage)
                within_target = byte_size <= config.target_max_bytes
                tolerance_used = False
                quality_proof: str | None = None

                if not validation.valid:
                    raise ValidationFailedError(
                        "model_size_budget_exceeded"
                        if not validation.checks.within_size_budget
                        else "glb_validation_failed",
                        "; ".join(validation.issues) or "GLB reprovado na validação automatizada.",
                        validation_report=validation.to_contract_dict(),
                    )

                if not within_target:
                    if byte_size <= config.hard_max_bytes and processed.has_textures and processed.has_uvs and validation.checks.viewer_openable:
                        tolerance_used = True
                        quality_proof = (
                            f"Entrega aprovada na tolerância de +2 MB ({byte_size} <= {config.hard_max_bytes} bytes) "
                            f"com qualidade validada ({processed.triangle_count} triângulos, textura "
                            f"{processed.texture_max_resolution_px}px, 0 erros glTF)."
                        )
                    else:
                        raise ValidationFailedError(
                            "model_size_budget_exceeded",
                            f"GLB ({byte_size} bytes) ultrapassou o orçamento máximo ({config.hard_max_bytes} bytes).",
                            validation_report=validation.to_contract_dict(),
                        )

                quality_metrics = ModelQualityMetrics(
                    byte_size=byte_size,
                    target_max_bytes=config.target_max_bytes,
                    hard_max_bytes=config.hard_max_bytes,
                    within_target_budget=within_target,
                    quality_tolerance_used=tolerance_used,
                    quality_proof_summary=quality_proof,
                    triangle_count=processed.triangle_count,
                    original_triangle_count=processed.original_triangle_count,
                    vertex_count=processed.vertex_count,
                    mesh_count=processed.mesh_count,
                    material_count=processed.material_count,
                    texture_count=processed.texture_count,
                    texture_max_resolution_px=processed.texture_max_resolution_px,
                    has_uvs=processed.has_uvs,
                    has_textures=processed.has_textures,
                    component_count_before_cleanup=processed.component_count_before_cleanup,
                    component_count_after_cleanup=processed.component_count_after_cleanup,
                )
                stage_durations["validate"] = _elapsed_ms(stage_start)

                # Stage 8: atomic immutable artifact write
                current_stage = "store"
                _emit_telemetry(
                    "photogrammetry.stage_changed",
                    jobId=manifest.job_id,
                    stage=current_stage,
                    progressPercent=None,
                )
                stage_start = time.monotonic()
                check_deadline(deadline, current_stage)
                with tracer.start_as_current_span("photogrammetry.storage.write"):
                    sha256_hex, stored_bytes = self._artifact_store.store_immutable(
                        final_glb,
                        manifest.artifact_output_path,
                    )
                if stored_bytes != byte_size:
                    raise ValidationFailedError(
                        "artifact_size_mismatch",
                        "Tamanho do artefato persistido diverge do GLB validado.",
                    )
                stage_durations["store"] = _elapsed_ms(stage_start)

            duration_ms = _elapsed_ms(overall_start)
            _emit_telemetry(
                "photogrammetry.pipeline_succeeded",
                jobId=manifest.job_id,
                captureId=manifest.capture_id,
                artifactVersion=manifest.artifact_version,
                byteSize=byte_size,
                triangleCount=quality_metrics.triangle_count,
                durationMs=duration_ms,
                ktx2Applied=compression.ktx2_applied,
                meshoptApplied=compression.meshopt_applied,
            )
            return {
                "status": "succeeded",
                "pipelineVersion": PIPELINE_VERSION,
                "engine": config.engine,
                "engineVersion": engine_version,
                "toolVersions": tool_versions,
                "pipelineConfig": config.to_contract_dict(),
                "durationMs": duration_ms,
                "stageDurationsMs": stage_durations,
                "artifactPath": str(manifest.artifact_output_path),
                "sha256Hex": sha256_hex,
                "dimensions": processed.dimensions.to_contract_dict(),
                "compression": compression.to_contract_dict(),
                "qualityMetrics": quality_metrics.to_contract_dict(),
                "validationReport": validation.to_contract_dict(),
                "eligibleForPublish": True,
            }

        except PipelineError as exc:
            duration_ms = _elapsed_ms(overall_start)
            _emit_telemetry(
                "photogrammetry.pipeline_failed",
                jobId=manifest.job_id,
                captureId=manifest.capture_id,
                stage=exc.stage,
                failureCode=exc.code,
                retryable=exc.retryable,
                durationMs=duration_ms,
            )
            return {
                "status": "failed",
                "pipelineVersion": PIPELINE_VERSION,
                "engine": config.engine,
                "engineVersion": engine_version,
                "toolVersions": tool_versions,
                "pipelineConfig": config.to_contract_dict(),
                "durationMs": duration_ms,
                "stageDurationsMs": stage_durations,
                "stage": exc.stage,
                "failureCode": exc.code[:64],
                "failureReason": exc.message,
                "retryable": exc.retryable,
                "validationReport": exc.validation_report,
            }
        except MemoryError:
            duration_ms = _elapsed_ms(overall_start)
            err = ResourceLimitError(
                "oom_killed",
                current_stage,
                "Limite de memória atingido durante o processamento 3D.",
            )
            _emit_telemetry(
                "photogrammetry.pipeline_failed",
                jobId=manifest.job_id,
                captureId=manifest.capture_id,
                stage=current_stage,
                failureCode=err.code,
                retryable=False,
                durationMs=duration_ms,
            )
            return {
                "status": "failed",
                "pipelineVersion": PIPELINE_VERSION,
                "engine": config.engine,
                "engineVersion": engine_version,
                "toolVersions": tool_versions,
                "pipelineConfig": config.to_contract_dict(),
                "durationMs": duration_ms,
                "stageDurationsMs": stage_durations,
                "stage": current_stage,
                "failureCode": err.code,
                "failureReason": err.message,
                "retryable": False,
                "validationReport": None,
            }
        except Exception as exc:
            duration_ms = _elapsed_ms(overall_start)
            reason = sanitize_failure_reason(str(exc), "Erro inesperado no worker Python.")
            _emit_telemetry(
                "photogrammetry.pipeline_failed",
                jobId=manifest.job_id,
                captureId=manifest.capture_id,
                stage=current_stage,
                failureCode="unexpected_worker_error",
                errorType=type(exc).__name__,
                durationMs=duration_ms,
            )
            return {
                "status": "failed",
                "pipelineVersion": PIPELINE_VERSION,
                "engine": config.engine,
                "engineVersion": engine_version,
                "toolVersions": tool_versions,
                "pipelineConfig": config.to_contract_dict(),
                "durationMs": duration_ms,
                "stageDurationsMs": stage_durations,
                "stage": current_stage,
                "failureCode": "unexpected_worker_error",
                "failureReason": reason,
                "retryable": True,
                "validationReport": None,
            }
