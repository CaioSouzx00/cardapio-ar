from __future__ import annotations

import ctypes
import os
import shutil
import stat
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from ..domain.errors import ProcessingTimeoutError, ResourceLimitError


def check_deadline(deadline_monotonic: float, stage: str) -> None:
    if time.monotonic() > deadline_monotonic:
        raise ProcessingTimeoutError(stage)


def get_process_rss_bytes() -> int:
    """Return current process RSS in bytes across Linux/macOS/Windows without extra deps."""
    if os.name == "nt":
        try:
            class _ProcessMemoryCounters(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_ulong),
                    ("PageFaultCount", ctypes.c_ulong),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            counters = _ProcessMemoryCounters()
            counters.cb = ctypes.sizeof(_ProcessMemoryCounters)
            kernel32 = ctypes.windll.kernel32
            kernel32.GetCurrentProcess.restype = ctypes.c_void_p
            kernel32.K32GetProcessMemoryInfo.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(_ProcessMemoryCounters),
                ctypes.c_ulong,
            ]
            kernel32.K32GetProcessMemoryInfo.restype = ctypes.c_int
            handle = kernel32.GetCurrentProcess()
            if kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                return int(counters.WorkingSetSize)
        except Exception:
            return 0
        return 0

    try:
        statm = Path("/proc/self/statm")
        if statm.exists():
            pages = int(statm.read_text(encoding="ascii").split()[1])
            return pages * os.sysconf("SC_PAGE_SIZE")
    except Exception:
        pass

    try:
        import resource  # POSIX only

        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return int(rss * 1024)
    except Exception:
        return 0


def enforce_memory_budget(
    max_memory_mb: int,
    stage: str,
    *,
    estimated_additional_bytes: int = 0,
    rss_reader: Callable[[], int] = get_process_rss_bytes,
) -> None:
    limit_bytes = max_memory_mb * 1024 * 1024
    current_rss = rss_reader()
    if current_rss > limit_bytes or (current_rss + estimated_additional_bytes) > limit_bytes:
        raise ResourceLimitError(
            "resource_limit_exceeded",
            stage,
            f"Limite de memória ({max_memory_mb} MB) excedido na etapa {stage}.",
        )


def build_posix_limit_preexec(max_memory_mb: int, timeout_seconds: int) -> Callable[[], None] | None:
    """Create a preexec_fn limiting child address space and CPU time on POSIX hosts."""
    if os.name != "posix":
        return None

    import resource

    mem_bytes = max(128, max_memory_mb) * 1024 * 1024
    cpu_seconds = max(5, timeout_seconds)

    def _apply_limits() -> None:
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds))
        try:
            resource.setrlimit(resource.RLIMIT_AS, (mem_bytes, mem_bytes))
        except (ValueError, OSError):
            pass

    return _apply_limits


def build_sanitized_subprocess_env(work_dir: Path, max_cpu_threads: int) -> dict[str, str]:
    """Pass only minimal safe environment variables to child tools (no DB/Redis/API secrets)."""
    threads = str(max(1, max_cpu_threads))
    env: dict[str, str] = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONUTF8": "1",
        "OMP_NUM_THREADS": threads,
        "OPENBLAS_NUM_THREADS": threads,
        "MKL_NUM_THREADS": threads,
        "NUMEXPR_NUM_THREADS": threads,
        "TMPDIR": str(work_dir),
        "TEMP": str(work_dir),
        "TMP": str(work_dir),
    }
    if os.name == "nt":
        for key in ("SYSTEMROOT", "COMSPEC", "WINDIR", "NUMBER_OF_PROCESSORS"):
            val = os.environ.get(key)
            if val:
                env[key] = val
    return env


def _handle_remove_readonly(func: Callable[[str], Any], path: str, _exc: BaseException) -> None:
    try:
        os.chmod(path, stat.S_IWRITE)
        func(path)
    except OSError:
        pass


class IsolatedJobWorkspace:
    """Context manager guaranteeing isolated job temp directory and unconditional cleanup."""

    def __init__(self, temp_root: Path, job_id: str) -> None:
        self._temp_root = temp_root.resolve()
        self._job_id = job_id
        self.job_dir: Path | None = None

    def __enter__(self) -> Path:
        self._temp_root.mkdir(parents=True, exist_ok=True)
        safe_prefix = f"cardapio-{self._job_id[:8]}-"
        created = Path(tempfile.mkdtemp(prefix=safe_prefix, dir=str(self._temp_root))).resolve()
        if not created.is_relative_to(self._temp_root):
            raise RuntimeError("Isolated workspace escaped configured temp root")
        if os.name == "posix":
            os.chmod(created, 0o700)
        (created / "photos").mkdir(exist_ok=True)
        (created / "work").mkdir(exist_ok=True)
        self.job_dir = created
        return created

    def __exit__(self, _exc_type: object, _exc: object, _tb: object) -> None:
        if self.job_dir is not None and self.job_dir.exists():
            if sys.version_info >= (3, 12):
                shutil.rmtree(self.job_dir, onexc=_handle_remove_readonly)
            else:
                shutil.rmtree(self.job_dir, onerror=_handle_remove_readonly)
