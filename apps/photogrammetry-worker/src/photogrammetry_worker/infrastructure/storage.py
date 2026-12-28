from __future__ import annotations

import hashlib
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import Callable

from PIL import Image, UnidentifiedImageError

from ..domain.errors import InvalidInputError, PartialStageError
from ..domain.models import InputPhoto, StagedPhoto

_SAFE_STORAGE_KEY_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$"
)
_MIN_TOTAL_PHOTOS = 20
_MAX_TOTAL_PHOTOS = 36
_MIN_GROUP_COUNTS = {"ring_low": 12, "ring_high": 6, "top": 2}
_MIN_SHORT_SIDE_PX = 720
_MIN_LONG_SIDE_PX = 1280


def sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(65_536)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
    return digest.hexdigest(), total


class LocalPhotoStorageClient:
    """Downloads/stages sanitized photos from local private storage into an isolated workspace."""

    def __init__(self, storage_root: Path) -> None:
        self._storage_root = storage_root.resolve()

    def fetch_to_workspace(
        self,
        photos: tuple[InputPhoto, ...],
        dest_dir: Path,
        on_progress: Callable[[int, int], None] | None = None,
    ) -> list[StagedPhoto]:
        if len(photos) < _MIN_TOTAL_PHOTOS or len(photos) > _MAX_TOTAL_PHOTOS:
            raise InvalidInputError(
                "capture_incomplete",
                f"Quantidade de fotos inválida ({len(photos)}); esperado entre {_MIN_TOTAL_PHOTOS} e {_MAX_TOTAL_PHOTOS}.",
            )

        group_counts = {"ring_low": 0, "ring_high": 0, "top": 0}
        staged: list[StagedPhoto] = []
        dest_resolved = dest_dir.resolve()
        dest_resolved.mkdir(parents=True, exist_ok=True)

        total_photos = len(photos)
        for index, photo in enumerate(photos, start=1):
            if not _SAFE_STORAGE_KEY_RE.match(photo.storage_key):
                raise InvalidInputError(
                    "invalid_storage_key",
                    f"Chave de foto inválida para o slot {photo.slot_key}.",
                )

            source_path = (self._storage_root / photo.storage_key).resolve()
            if not source_path.is_relative_to(self._storage_root):
                raise InvalidInputError(
                    "invalid_storage_key",
                    f"Caminho fora do diretório de captura para o slot {photo.slot_key}.",
                )
            if not source_path.is_file():
                raise InvalidInputError(
                    "missing_capture_photo",
                    f"Foto sanitizada ausente no storage para o slot {photo.slot_key}.",
                )

            ext = photo.storage_key.rsplit(".", 1)[1]
            safe_slot = re.sub(r"[^a-zA-Z0-9_-]", "_", photo.slot_key)
            staged_path = (dest_resolved / f"{safe_slot}.{ext}").resolve()
            if not staged_path.is_relative_to(dest_resolved):
                raise InvalidInputError("invalid_slot_key", "Slot de foto inválido.")

            shutil.copyfile(source_path, staged_path)
            actual_sha256, actual_size = sha256_file(staged_path)
            if actual_size != photo.byte_size:
                raise InvalidInputError(
                    "photo_size_mismatch",
                    f"Tamanho divergente da foto no slot {photo.slot_key}.",
                )
            if actual_sha256 != photo.sha256_hex:
                raise InvalidInputError(
                    "photo_checksum_mismatch",
                    f"Checksum SHA-256 divergente no slot {photo.slot_key}.",
                )

            try:
                with Image.open(staged_path) as img:
                    img.verify()
                with Image.open(staged_path) as img:
                    width, height = img.size
            except (UnidentifiedImageError, OSError, SyntaxError) as exc:
                raise InvalidInputError(
                    "invalid_image",
                    f"Imagem corrompida ou ilegível no slot {photo.slot_key}.",
                ) from exc

            if min(width, height) < _MIN_SHORT_SIDE_PX or max(width, height) < _MIN_LONG_SIDE_PX:
                raise InvalidInputError(
                    "insufficient_resolution",
                    f"Resolução insuficiente ({width}x{height}) no slot {photo.slot_key}.",
                )

            group_counts[photo.angle_group] += 1
            staged.append(StagedPhoto(photo=photo, local_path=staged_path))
            if on_progress is not None:
                on_progress(index, total_photos)

        for group, minimum in _MIN_GROUP_COUNTS.items():
            if group_counts[group] < minimum:
                raise InvalidInputError(
                    "capture_incomplete",
                    f"Cobertura insuficiente no grupo {group}: {group_counts[group]}/{minimum}.",
                )

        return staged


class LocalImmutableArtifactStore:
    """Writes immutable GLB artifacts atomically without overwriting existing versions."""

    def store_immutable(self, source_glb: Path, target_glb_path: Path) -> tuple[str, int]:
        if target_glb_path.suffix.lower() != ".glb":
            raise PartialStageError(
                "invalid_artifact_path",
                "store",
                "O artefato final precisa ter extensão .glb.",
                retryable=False,
            )

        resolved_target = target_glb_path.resolve()
        if resolved_target.exists():
            raise PartialStageError(
                "artifact_already_exists",
                "store",
                "O artefato versionado já existe e não pode ser sobrescrito.",
                retryable=False,
            )

        resolved_target.parent.mkdir(parents=True, exist_ok=True)
        temp_path = resolved_target.with_name(f".{resolved_target.name}.{uuid.uuid4().hex}.tmp")
        try:
            shutil.copyfile(source_glb, temp_path)
            with temp_path.open("rb+") as handle:
                handle.flush()
                os.fsync(handle.fileno())
            if resolved_target.exists():
                raise PartialStageError(
                    "artifact_already_exists",
                    "store",
                    "Conflito de imutabilidade ao gravar artefato versionado.",
                    retryable=False,
                )
            os.replace(temp_path, resolved_target)
        except Exception:
            if temp_path.exists():
                temp_path.unlink(missing_ok=True)
            raise

        return sha256_file(resolved_target)
