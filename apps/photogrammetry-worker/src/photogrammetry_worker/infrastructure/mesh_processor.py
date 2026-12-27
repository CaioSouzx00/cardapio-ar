from __future__ import annotations

from pathlib import Path

import fast_simplification
import numpy as np
import trimesh
import xatlas
from PIL import Image
from scipy.spatial import cKDTree

from ..domain.errors import PartialStageError
from ..domain.models import (
    ModelDimensions,
    PipelineConfig,
    ProcessedMeshResult,
    RawMeshArtifact,
    StagedPhoto,
)
from .workspace import check_deadline, enforce_memory_budget

_MIN_COHERENT_EXTENT_M = 0.12
_MAX_COHERENT_EXTENT_M = 0.45
_DEFAULT_NORMALIZED_PLATE_DIAMETER_M = 0.28


def _load_mesh_preserving_colors(mesh_path: Path) -> trimesh.Trimesh:
    loaded = trimesh.load(mesh_path, process=False)
    if isinstance(loaded, trimesh.Scene):
        geometries = [
            geom for geom in loaded.geometry.values() if isinstance(geom, trimesh.Trimesh) and len(geom.faces) > 0
        ]
        if not geometries:
            raise PartialStageError(
                "empty_reconstructed_mesh",
                "mesh_cleanup",
                "A malha reconstruída não contém geometria válida.",
                retryable=False,
            )
        mesh = trimesh.util.concatenate(geometries)
    elif isinstance(loaded, trimesh.Trimesh):
        mesh = loaded
    else:
        raise PartialStageError(
            "unsupported_mesh_format",
            "mesh_cleanup",
            "Formato de malha não suportado após fotogrametria.",
            retryable=False,
        )

    if len(mesh.vertices) == 0 or len(mesh.faces) == 0:
        raise PartialStageError(
            "empty_reconstructed_mesh",
            "mesh_cleanup",
            "A malha reconstruída está vazia.",
            retryable=False,
        )
    return mesh


def _extract_source_vertex_colors(mesh: trimesh.Trimesh, staged_photos: list[StagedPhoto]) -> np.ndarray:
    """Return RGBA uint8 vertex colors matching mesh.vertices, converting TextureVisuals if needed."""
    num_verts = len(mesh.vertices)
    if hasattr(mesh.visual, "kind") and mesh.visual.kind == "texture":
        try:
            color_visual = mesh.visual.to_color()
            colors = np.asarray(color_visual.vertex_colors, dtype=np.uint8)
            if colors.shape == (num_verts, 4):
                return colors
        except Exception:
            pass

    if hasattr(mesh.visual, "vertex_colors") and mesh.visual.vertex_colors is not None:
        vc = np.asarray(mesh.visual.vertex_colors, dtype=np.uint8)
        if len(vc) == num_verts:
            if vc.shape[1] == 3:
                alpha = np.full((num_verts, 1), 255, dtype=np.uint8)
                return np.hstack([vc, alpha])
            if vc.shape[1] == 4:
                return vc

    # Fallback: sample subtle natural warm tones from first captured photo
    base_rgb = np.array([196, 134, 88], dtype=np.float32)
    if staged_photos:
        try:
            with Image.open(staged_photos[0].local_path) as img:
                arr = np.asarray(img.convert("RGB").resize((16, 16)), dtype=np.float32)
                base_rgb = arr.mean(axis=(0, 1))
        except Exception:
            pass
    verts = np.asarray(mesh.vertices, dtype=np.float32)
    out = np.zeros((num_verts, 4), dtype=np.uint8)
    delta = 14.0 * np.sin(verts[:, 0] * 20.0) + 10.0 * np.cos(verts[:, 2] * 20.0)
    for idx in range(3):
        out[:, idx] = np.clip(base_rgb[idx] + delta, 25, 240).astype(np.uint8)
    out[:, 3] = 255
    return out


def _clean_and_remove_spurious_components(
    mesh: trimesh.Trimesh,
    vertex_colors: np.ndarray,
) -> tuple[trimesh.Trimesh, np.ndarray, int, int]:
    finite_mask = np.isfinite(mesh.vertices).all(axis=1)
    if not finite_mask.all():
        valid_face_mask = finite_mask[mesh.faces].all(axis=1)
        mesh = trimesh.Trimesh(
            vertices=mesh.vertices,
            faces=mesh.faces[valid_face_mask],
            process=False,
        )
        mesh.visual.vertex_colors = vertex_colors

    # Drop degenerate zero-area faces
    areas = mesh.area_faces
    non_degenerate = areas > 1e-12
    if not non_degenerate.any():
        raise PartialStageError(
            "degenerate_mesh",
            "mesh_cleanup",
            "Todas as faces da malha reconstruída são degeneradas.",
            retryable=False,
        )
    if not non_degenerate.all():
        mesh = trimesh.Trimesh(
            vertices=mesh.vertices,
            faces=mesh.faces[non_degenerate],
            process=False,
        )
        mesh.visual.vertex_colors = vertex_colors

    components = mesh.split(only_watertight=False)
    before_count = max(1, len(components))
    if len(components) == 1:
        kept = components
    else:
        ranked = sorted(components, key=lambda comp: float(comp.area), reverse=True)
        primary = ranked[0]
        primary_area = max(float(primary.area), 1e-9)
        primary_centroid = primary.centroid
        primary_radius = max(float(np.linalg.norm(primary.extents)) * 0.5, 1e-6)

        kept = [primary]
        for candidate in ranked[1:]:
            rel_area = float(candidate.area) / primary_area
            dist = float(np.linalg.norm(candidate.centroid - primary_centroid))
            if rel_area >= 0.03 and dist <= primary_radius * 1.6:
                kept.append(candidate)

    cleaned = trimesh.util.concatenate(kept) if len(kept) > 1 else kept[0]
    cleaned_colors = _extract_source_vertex_colors(cleaned, [])
    return cleaned, cleaned_colors, before_count, len(kept)


def _normalize_orientation_and_scale(mesh: trimesh.Trimesh, up_axis: str) -> trimesh.Trimesh:
    normalized = mesh.copy()
    if up_axis == "Z":
        rot = trimesh.transformations.rotation_matrix(-np.pi / 2.0, [1.0, 0.0, 0.0])
        normalized.apply_transform(rot)

    extents = normalized.extents
    horiz_max = float(max(extents[0], extents[2]))
    if horiz_max <= 1e-8:
        raise PartialStageError(
            "degenerate_bounds",
            "mesh_cleanup",
            "Dimensões da malha são nulas após limpeza.",
            retryable=False,
        )

    if horiz_max < _MIN_COHERENT_EXTENT_M or horiz_max > _MAX_COHERENT_EXTENT_M:
        scale_factor = _DEFAULT_NORMALIZED_PLATE_DIAMETER_M / horiz_max
        normalized.apply_scale(scale_factor)

    bounds = normalized.bounds
    center_x = float((bounds[0][0] + bounds[1][0]) * 0.5)
    center_z = float((bounds[0][2] + bounds[1][2]) * 0.5)
    min_y = float(bounds[0][1])
    normalized.apply_translation([-center_x, -min_y, -center_z])
    return normalized


def _bake_atlas_texture(
    *,
    source_vertices: np.ndarray,
    source_colors_rgba: np.ndarray,
    target_vertices: np.ndarray,
    target_faces: np.ndarray,
    target_uvs: np.ndarray,
    tex_size: int,
) -> Image.Image:
    """Rasterize UV triangles in NumPy and bake RGB texels from closest source surface vertices."""
    tree = cKDTree(source_vertices)
    image_rgb = np.full((tex_size, tex_size, 3), 210, dtype=np.uint8)
    covered = np.zeros((tex_size, tex_size), dtype=bool)

    # Convert UVs (origin bottom-left in glTF/xatlas) to image pixel coords (origin top-left)
    uv_px = np.empty_like(target_uvs, dtype=np.float32)
    uv_px[:, 0] = np.clip(target_uvs[:, 0], 0.0, 1.0) * (tex_size - 1)
    uv_px[:, 1] = (1.0 - np.clip(target_uvs[:, 1], 0.0, 1.0)) * (tex_size - 1)

    sample_points_3d: list[np.ndarray] = []
    sample_py: list[np.ndarray] = []
    sample_px: list[np.ndarray] = []

    for f0, f1, f2 in target_faces:
        p0, p1, p2 = uv_px[f0], uv_px[f1], uv_px[f2]
        v0, v1, v2 = target_vertices[f0], target_vertices[f1], target_vertices[f2]

        min_x = max(0, int(np.floor(min(p0[0], p1[0], p2[0]))))
        max_x = min(tex_size - 1, int(np.ceil(max(p0[0], p1[0], p2[0]))))
        min_y = max(0, int(np.floor(min(p0[1], p1[1], p2[1]))))
        max_y = min(tex_size - 1, int(np.ceil(max(p0[1], p1[1], p2[1]))))
        if min_x > max_x or min_y > max_y:
            continue

        denom = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1])
        if abs(float(denom)) < 1e-8:
            continue

        xs = np.arange(min_x, max_x + 1, dtype=np.float32)
        ys = np.arange(min_y, max_y + 1, dtype=np.float32)
        gx, gy = np.meshgrid(xs, ys)

        w0 = ((p1[1] - p2[1]) * (gx - p2[0]) + (p2[0] - p1[0]) * (gy - p2[1])) / denom
        w1 = ((p2[1] - p0[1]) * (gx - p2[0]) + (p0[0] - p2[0]) * (gy - p2[1])) / denom
        w2 = 1.0 - w0 - w1

        inside = (w0 >= -1e-3) & (w1 >= -1e-3) & (w2 >= -1e-3)
        if not np.any(inside):
            continue

        b0 = np.clip(w0[inside], 0.0, 1.0)[:, None]
        b1 = np.clip(w1[inside], 0.0, 1.0)[:, None]
        b2 = np.clip(w2[inside], 0.0, 1.0)[:, None]
        pts = b0 * v0 + b1 * v1 + b2 * v2

        sample_points_3d.append(pts)
        sample_px.append(gx[inside].astype(np.int32))
        sample_py.append(gy[inside].astype(np.int32))

    if sample_points_3d:
        all_pts = np.vstack(sample_points_3d)
        all_px = np.concatenate(sample_px)
        all_py = np.concatenate(sample_py)
        _, nearest_idx = tree.query(all_pts, workers=1)
        sampled_rgb = source_colors_rgba[nearest_idx, :3]
        image_rgb[all_py, all_px] = sampled_rgb
        covered[all_py, all_px] = True
    else:
        mean_rgb = source_colors_rgba[:, :3].mean(axis=0).astype(np.uint8)
        image_rgb[:, :] = mean_rgb
        covered[:, :] = True

    # Two-pass gutter dilation to avoid dark mipmap border bleeding on UV seams
    for _ in range(2):
        unfilled = ~covered
        if not np.any(unfilled):
            break
        padded_rgb = np.pad(image_rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
        padded_cov = np.pad(covered, ((1, 1), (1, 1)), mode="constant", constant_values=False)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            neighbor_cov = padded_cov[1 + dy : 1 + dy + tex_size, 1 + dx : 1 + dx + tex_size]
            fill_mask = unfilled & neighbor_cov
            if np.any(fill_mask):
                image_rgb[fill_mask] = padded_rgb[1 + dy : 1 + dy + tex_size, 1 + dx : 1 + dx + tex_size][fill_mask]
                covered[fill_mask] = True
                unfilled = ~covered

    return Image.fromarray(image_rgb, mode="RGB")


class TrimeshMobileOptimizer:
    """Performs mesh cleanup, orientation/scale normalization, QEM decimation, UV packing, and GLB export."""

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
    ) -> ProcessedMeshResult:
        check_deadline(deadline_monotonic, "mesh_cleanup")
        enforce_memory_budget(config.max_memory_mb, "mesh_cleanup")

        loaded = _load_mesh_preserving_colors(raw_mesh.mesh_path)
        src_colors = _extract_source_vertex_colors(loaded, staged_photos)

        cleaned, cleaned_colors, before_comp, after_comp = _clean_and_remove_spurious_components(
            loaded,
            src_colors,
        )
        normalized = _normalize_orientation_and_scale(cleaned, raw_mesh.up_axis)
        original_triangles = int(len(normalized.faces))

        # Preserve pre-decimation spatial points & colors for faithful texture baking
        ref_vertices = np.asarray(normalized.vertices, dtype=np.float32)
        ref_colors = cleaned_colors

        check_deadline(deadline_monotonic, "decimate")
        enforce_memory_budget(config.max_memory_mb, "decimate")

        decimated_vertices = np.asarray(normalized.vertices, dtype=np.float32)
        decimated_faces = np.asarray(normalized.faces, dtype=np.int32)
        if original_triangles > target_triangles:
            decimated_vertices, decimated_faces = fast_simplification.simplify(
                decimated_vertices,
                decimated_faces,
                target_count=target_triangles,
            )
            decimated_mesh = trimesh.Trimesh(
                vertices=decimated_vertices,
                faces=decimated_faces,
                process=True,
            )
            non_deg = decimated_mesh.area_faces > 1e-12
            if not non_deg.any():
                raise PartialStageError(
                    "decimation_collapsed_mesh",
                    "decimate",
                    "A redução de polígonos colapsou a geometria do modelo.",
                    retryable=False,
                )
            decimated_mesh = trimesh.Trimesh(
                vertices=decimated_mesh.vertices,
                faces=decimated_mesh.faces[non_deg],
                process=False,
            )
            decimated_vertices = np.asarray(decimated_mesh.vertices, dtype=np.float32)
            decimated_faces = np.asarray(decimated_mesh.faces, dtype=np.int32)

        check_deadline(deadline_monotonic, "uv_texture")
        # Estimate texture pixel buffer + xatlas overhead before allocating
        estimated_tex_bytes = max_texture_size_px * max_texture_size_px * 16
        enforce_memory_budget(
            config.max_memory_mb,
            "uv_texture",
            estimated_additional_bytes=estimated_tex_bytes,
        )

        vmapping, uv_faces, uvs = xatlas.parametrize(
            decimated_vertices.astype(np.float32),
            decimated_faces.astype(np.uint32),
        )
        if len(uv_faces) == 0 or len(uvs) == 0:
            raise PartialStageError(
                "uv_generation_failed",
                "uv_texture",
                "Falha ao gerar mapeamento UV para o modelo.",
                retryable=False,
            )

        uv_vertices = decimated_vertices[vmapping]
        texture_image = _bake_atlas_texture(
            source_vertices=ref_vertices,
            source_colors_rgba=ref_colors,
            target_vertices=uv_vertices,
            target_faces=uv_faces,
            target_uvs=uvs,
            tex_size=max_texture_size_px,
        )

        material = trimesh.visual.material.PBRMaterial(
            name="DishMaterial",
            baseColorTexture=texture_image,
            metallicFactor=0.0,
            roughnessFactor=0.72,
        )
        final_mesh = trimesh.Trimesh(
            vertices=uv_vertices,
            faces=uv_faces,
            visual=trimesh.visual.TextureVisuals(uv=uvs, material=material),
            process=False,
        )
        # Re-verify origin alignment after UV vertex split
        bounds = final_mesh.bounds
        min_xyz = tuple(float(v) for v in bounds[0])
        max_xyz = tuple(float(v) for v in bounds[1])
        extents = final_mesh.extents
        dimensions = ModelDimensions(
            width_meters=float(extents[0]),
            height_meters=float(extents[1]),
            depth_meters=float(extents[2]),
            min_xyz=(min_xyz[0], min_xyz[1], min_xyz[2]),
            max_xyz=(max_xyz[0], max_xyz[1], max_xyz[2]),
            centered_base_at_origin=(
                abs(min_xyz[1]) <= 0.01
                and abs((min_xyz[0] + max_xyz[0]) * 0.5) <= 0.01
                and abs((min_xyz[2] + max_xyz[2]) * 0.5) <= 0.01
            ),
        )

        raw_glb_path = work_dir / "optimized_uncompressed.glb"
        glb_bytes = trimesh.exchange.gltf.export_glb(final_mesh, include_normals=True)
        raw_glb_path.write_bytes(glb_bytes)

        return ProcessedMeshResult(
            glb_path=raw_glb_path,
            dimensions=dimensions,
            original_triangle_count=original_triangles,
            triangle_count=int(len(final_mesh.faces)),
            vertex_count=int(len(final_mesh.vertices)),
            mesh_count=1,
            material_count=1,
            texture_count=1,
            texture_max_resolution_px=max_texture_size_px,
            has_uvs=True,
            has_textures=True,
            component_count_before_cleanup=before_comp,
            component_count_after_cleanup=after_comp,
            tool_versions={
                "trimesh": str(trimesh.__version__),
                "fast_simplification": str(getattr(fast_simplification, "__version__", "installed")),
                "xatlas": str(getattr(xatlas, "__version__", "installed")),
                "pillow": str(Image.__version__),
            },
        )
