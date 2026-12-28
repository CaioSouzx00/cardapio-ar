from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from .application.pipeline import PhotogrammetryPipeline
from .domain.errors import InvalidInputError, sanitize_failure_reason
from .domain.models import InputPhoto, PipelineConfig, WorkerInputManifest
from .infrastructure.engines import resolve_engine
from .infrastructure.glb_postprocessor import NodeGlbPostProcessor
from .infrastructure.mesh_processor import TrimeshMobileOptimizer
from .infrastructure.storage import LocalImmutableArtifactStore, LocalPhotoStorageClient


def parse_manifest_dict(raw: dict[str, Any]) -> WorkerInputManifest:
    try:
        cfg_raw = raw["pipelineConfig"]
        config = PipelineConfig(
            engine=cfg_raw["engine"],
            target_max_bytes=int(cfg_raw["targetMaxBytes"]),
            hard_max_bytes=int(cfg_raw["hardMaxBytes"]),
            target_triangles=int(cfg_raw["targetTriangles"]),
            max_texture_size_px=int(cfg_raw["maxTextureSizePx"]),
            enable_ktx2=bool(cfg_raw["enableKtx2"]),
            enable_meshopt=bool(cfg_raw["enableMeshopt"]),
            timeout_seconds=int(cfg_raw["timeoutSeconds"]),
            max_memory_mb=int(cfg_raw["maxMemoryMb"]),
            max_cpu_threads=int(cfg_raw["maxCpuThreads"]),
        )
        photos = tuple(
            InputPhoto(
                slot_key=str(item["slotKey"]),
                angle_group=item["angleGroup"],
                storage_key=str(item["storageKey"]),
                sha256_hex=str(item["sha256Hex"]),
                byte_size=int(item["byteSize"]),
                width=int(item["width"]),
                height=int(item["height"]),
            )
            for item in raw["photos"]
        )
        glb_cmd_raw = raw.get("glbToolsCommand")
        glb_cmd = tuple(str(part) for part in glb_cmd_raw) if glb_cmd_raw else None
        return WorkerInputManifest(
            job_id=str(raw["jobId"]),
            capture_id=str(raw["captureId"]),
            dish_id=str(raw["dishId"]),
            restaurant_id=str(raw["restaurantId"]),
            protocol_version=raw["protocolVersion"],
            artifact_version=int(raw["artifactVersion"]),
            photo_storage_dir=Path(str(raw["photoStorageDir"])),
            artifact_output_path=Path(str(raw["artifactOutputPath"])),
            temp_work_root=Path(str(raw["tempWorkRoot"])),
            photos=photos,
            pipeline_config=config,
            glb_tools_command=glb_cmd,
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise InvalidInputError(
            "invalid_job_payload",
            sanitize_failure_reason(str(exc), "Manifesto de entrada inválido."),
        ) from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cardápio AR isolated Python 3D pipeline worker")
    parser.add_argument("--manifest", type=Path, help="Path to JSON input manifest (defaults to stdin)")
    args = parser.parse_args(argv)

    try:
        if args.manifest:
            raw_text = args.manifest.read_text(encoding="utf-8")
        else:
            raw_text = sys.stdin.read()
        raw_json = json.loads(raw_text)
        if not isinstance(raw_json, dict):
            raise InvalidInputError("invalid_job_payload", "Manifesto JSON deve ser um objeto.")
        manifest = parse_manifest_dict(raw_json)
        engine = resolve_engine(manifest.pipeline_config.engine)
        pipeline = PhotogrammetryPipeline(
            storage_client=LocalPhotoStorageClient(manifest.photo_storage_dir),
            engine=engine,
            mesh_optimizer=TrimeshMobileOptimizer(),
            post_processor=NodeGlbPostProcessor(manifest.glb_tools_command),
            artifact_store=LocalImmutableArtifactStore(),
        )
        endpoint = os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318")
        provider = TracerProvider(resource=Resource.create({"service.name": "cardapio-photogrammetry-worker"}))
        provider.add_span_processor(
            BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{endpoint}/v1/traces"))
        )
        trace.set_tracer_provider(provider)
        parent_context = propagate.extract(
            {
                "traceparent": os.environ.get("TRACEPARENT", ""),
                "tracestate": os.environ.get("TRACESTATE", ""),
            }
        )
        with trace.get_tracer("cardapio-photogrammetry-worker").start_as_current_span(
            "photogrammetry.pipeline", context=parent_context
        ) as span:
            span.set_attribute(
                "app.correlation_id",
                f"{span.get_span_context().trace_id:032x}",
            )
            result = pipeline.run(manifest)
        provider.force_flush(timeout_millis=500)
        provider.shutdown()
    except InvalidInputError as exc:
        result = {
            "status": "failed",
            "pipelineVersion": "1.0.0",
            "engine": "colmap_openmvs",
            "engineVersion": "unknown",
            "toolVersions": {},
            "pipelineConfig": {
                "engine": "colmap_openmvs",
                "targetMaxBytes": 10 * 1024 * 1024,
                "hardMaxBytes": 12 * 1024 * 1024,
                "targetTriangles": 35_000,
                "maxTextureSizePx": 1024,
                "enableKtx2": True,
                "enableMeshopt": True,
                "timeoutSeconds": 300,
                "maxMemoryMb": 2048,
                "maxCpuThreads": 4,
            },
            "durationMs": 0,
            "stageDurationsMs": {},
            "stage": exc.stage,
            "failureCode": exc.code,
            "failureReason": exc.message,
            "retryable": False,
            "validationReport": None,
        }
    except Exception as exc:
        result = {
            "status": "failed",
            "pipelineVersion": "1.0.0",
            "engine": "colmap_openmvs",
            "engineVersion": "unknown",
            "toolVersions": {},
            "pipelineConfig": {
                "engine": "colmap_openmvs",
                "targetMaxBytes": 10 * 1024 * 1024,
                "hardMaxBytes": 12 * 1024 * 1024,
                "targetTriangles": 35_000,
                "maxTextureSizePx": 1024,
                "enableKtx2": True,
                "enableMeshopt": True,
                "timeoutSeconds": 300,
                "maxMemoryMb": 2048,
                "maxCpuThreads": 4,
            },
            "durationMs": 0,
            "stageDurationsMs": {},
            "stage": "ingest",
            "failureCode": "invalid_job_payload",
            "failureReason": sanitize_failure_reason(str(exc), "Falha ao ler manifesto de entrada."),
            "retryable": False,
            "validationReport": None,
        }

    print(json.dumps(result, ensure_ascii=False), flush=True)
    return 0 if result["status"] == "succeeded" else 2
