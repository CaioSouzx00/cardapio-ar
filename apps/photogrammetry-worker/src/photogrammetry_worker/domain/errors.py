from __future__ import annotations

import re

_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s]+")
_POSIX_PATH_RE = re.compile(r"/(?:[\w.-]+/)+[\w.-]+")
_CONTROL_RE = re.compile(r"[\r\n\t]+")


def sanitize_failure_reason(raw: str, fallback: str = "Falha no pipeline 3D.") -> str:
    """Strip host filesystem paths and control characters before persisting or logging errors."""
    cleaned = _CONTROL_RE.sub(" ", raw or "")
    cleaned = _WIN_PATH_RE.sub("[path]", cleaned)
    cleaned = _POSIX_PATH_RE.sub("[path]", cleaned).strip()
    return (cleaned or fallback)[:480]


class PipelineError(Exception):
    """Base structured failure carrying stage, stable error code, and retryability."""

    def __init__(
        self,
        code: str,
        stage: str,
        message: str,
        *,
        retryable: bool = False,
        validation_report: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.stage = stage
        self.message = sanitize_failure_reason(message)
        self.retryable = retryable
        self.validation_report = validation_report


class InvalidInputError(PipelineError):
    def __init__(self, code: str, message: str, *, stage: str = "ingest") -> None:
        super().__init__(code, stage, message, retryable=False)


class EngineUnavailableError(PipelineError):
    def __init__(self, message: str) -> None:
        super().__init__("photogrammetry_engine_unavailable", "photogrammetry", message, retryable=False)


class ResourceLimitError(PipelineError):
    def __init__(self, code: str, stage: str, message: str) -> None:
        super().__init__(code, stage, message, retryable=False)


class ProcessingTimeoutError(PipelineError):
    def __init__(self, stage: str, message: str = "O processamento excedeu o tempo limite.") -> None:
        super().__init__("processing_timeout", stage, message, retryable=True)


class PartialStageError(PipelineError):
    def __init__(
        self,
        code: str,
        stage: str,
        message: str,
        *,
        retryable: bool = True,
    ) -> None:
        super().__init__(code, stage, message, retryable=retryable)


class ValidationFailedError(PipelineError):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        validation_report: dict[str, object] | None = None,
    ) -> None:
        super().__init__(
            code,
            "validate",
            message,
            retryable=False,
            validation_report=validation_report,
        )
