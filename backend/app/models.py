from __future__ import annotations

from enum import Enum
from pathlib import PurePosixPath, PureWindowsPath

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_CODE_BYTES = 100_000
MAX_FILES_PER_REQUEST = 40
MAX_TOTAL_CODE_BYTES = 2_000_000


class Severity(str, Enum):
    CRITICAL = "Critical"
    HIGH = "High"
    MEDIUM = "Medium"
    LOW = "Low"
    INFORMATIONAL = "Informational"


class CodeFile(BaseModel):
    path: str = Field(min_length=1, max_length=500)
    code: str = Field(max_length=MAX_CODE_BYTES)

    @field_validator("path")
    @classmethod
    def validate_path(cls, path: str) -> str:
        normalized = path.replace("\\", "/")
        parsed = PurePosixPath(normalized)
        windows_path = PureWindowsPath(path)
        if (
            parsed.is_absolute()
            or windows_path.is_absolute()
            or windows_path.drive
            or ".." in parsed.parts
            or not normalized.endswith(".py")
        ):
            raise ValueError("File paths must be relative Python source paths without traversal.")
        return normalized


class CodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str | None = Field(default=None, max_length=MAX_CODE_BYTES)
    files: list[CodeFile] | None = Field(default=None, max_length=MAX_FILES_PER_REQUEST)

    @model_validator(mode="after")
    def validate_source(self) -> CodeRequest:
        if (self.code is None) == (self.files is None):
            raise ValueError("Provide either 'code' or 'files'.")
        if self.files is not None and not self.files:
            raise ValueError("'files' must contain at least one Python file.")
        if self.code is not None and len(self.code.encode("utf-8")) > MAX_CODE_BYTES:
            raise ValueError("The submitted source exceeds the 100 KB per-file limit.")
        if self.files is not None and any(
            len(file.code.encode("utf-8")) > MAX_CODE_BYTES for file in self.files
        ):
            raise ValueError("Each submitted file must be no larger than 100 KB.")
        total_bytes = sum(len(file.code.encode("utf-8")) for file in self.files or [])
        if self.code is not None:
            total_bytes += len(self.code.encode("utf-8"))
        if total_bytes > MAX_TOTAL_CODE_BYTES:
            raise ValueError("The submitted source exceeds the 2 MB request limit.")
        return self


class RepositoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repository_url: str = Field(min_length=1, max_length=500)


class Finding(BaseModel):
    file_path: str
    title: str
    description: str
    severity: Severity
    line_number: int | None
    tool: str
    suggested_fix: str | None = None
    code_snippet: str | None = None


class ExplainRequest(BaseModel):
    finding: Finding
    code_context: str | None = Field(default=None, max_length=2_000)


def finding_to_legacy_dict(finding: Finding) -> dict[str, object]:
    result = finding.model_dump(mode="json")
    result.update(
        issue=finding.title,
        explanation=finding.description,
        line=finding.line_number,
    )
    return result
