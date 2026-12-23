from __future__ import annotations

import base64
import os
import re
from pathlib import PurePosixPath
from urllib.parse import quote, urlsplit

import httpx

from app.analysis import analyze_python_file
from app.models import Finding

GITHUB_API = "https://api.github.com"
MAX_FILE_BYTES = 200_000
MAX_REPOSITORY_BYTES = 2_000_000
MAX_PYTHON_FILES = 40
MAX_TREE_ENTRIES = 10_000
IGNORED_DIRECTORIES = {
    ".git",
    ".venv",
    "build",
    "dist",
    "node_modules",
    "site-packages",
    "vendor",
}
LANGUAGE_EXTENSIONS = {
    ".c": "C",
    ".cc": "C++",
    ".cpp": "C++",
    ".cs": "C#",
    ".go": "Go",
    ".java": "Java",
    ".js": "JavaScript",
    ".jsx": "JavaScript",
    ".kt": "Kotlin",
    ".php": "PHP",
    ".py": "Python",
    ".rb": "Ruby",
    ".rs": "Rust",
    ".scala": "Scala",
    ".sh": "Shell",
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
}
GITHUB_LANGUAGE_NAMES = {
    "c": "C",
    "c#": "C#",
    "c++": "C++",
    "go": "Go",
    "java": "Java",
    "javascript": "JavaScript",
    "kotlin": "Kotlin",
    "php": "PHP",
    "python": "Python",
    "ruby": "Ruby",
    "rust": "Rust",
    "scala": "Scala",
    "shell": "Shell",
    "typescript": "TypeScript",
}


class RepositoryError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def parse_repository_url(repository_url: str) -> tuple[str, str]:
    try:
        parsed = urlsplit(repository_url.strip())
        has_port = parsed.port is not None
    except ValueError as error:
        raise RepositoryError("The GitHub repository URL is malformed.") from error
    if (
        parsed.scheme != "https"
        or parsed.hostname != "github.com"
        or has_port
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise RepositoryError("Enter a public GitHub repository URL, such as https://github.com/owner/repo.")
    parts = [part for part in parsed.path.strip("/").split("/") if part]
    if len(parts) != 2 or any(not re.fullmatch(r"[A-Za-z0-9_.-]+", part) for part in parts):
        raise RepositoryError("The URL must point to a repository in the form https://github.com/owner/repo.")
    owner, repository = parts
    if owner in {".", ".."} or repository in {".", ".."}:
        raise RepositoryError("The repository URL contains an invalid owner or repository name.")
    repository = repository.removesuffix(".git")
    if not owner or not repository:
        raise RepositoryError("The repository URL must include an owner and repository name.")
    return owner, repository


def _request_json(
    client: httpx.Client, endpoint: str, token: str | None = None
) -> dict[str, object] | list[object]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        response = client.get(f"{GITHUB_API}{endpoint}", headers=headers)
    except httpx.TimeoutException as error:
        raise RepositoryError("GitHub did not respond in time. Please try again.", 504) from error
    except httpx.RequestError as error:
        raise RepositoryError(f"Could not connect to GitHub: {error}", 502) from error
    if response.status_code == 404:
        raise RepositoryError("Repository not found or it is not publicly accessible.", 404)
    if response.status_code in {403, 429}:
        if (
            response.status_code == 429
            or response.headers.get("X-RateLimit-Remaining") == "0"
            or "rate limit" in response.text.lower()
        ):
            raise RepositoryError("GitHub API rate limit reached. Try again later.", 429)
        raise RepositoryError("GitHub denied access to this repository.", 403)
    if response.status_code == 409:
        return {}
    if response.status_code >= 500:
        raise RepositoryError("GitHub is temporarily unavailable. Please try again.", 502)
    if response.is_error:
        raise RepositoryError(f"GitHub API request failed with status {response.status_code}.", 502)
    try:
        payload = response.json()
    except ValueError as error:
        raise RepositoryError("GitHub returned an unreadable response.", 502) from error
    if not isinstance(payload, (dict, list)):
        raise RepositoryError("GitHub returned an unexpected response.", 502)
    return payload


def _safe_repo_path(path: str) -> bool:
    parsed = PurePosixPath(path)
    return (
        not parsed.is_absolute()
        and ".." not in parsed.parts
        and not any(part.lower() in IGNORED_DIRECTORIES for part in parsed.parts)
    )


def _path_language(path: str) -> str | None:
    suffix = PurePosixPath(path).suffix.lower()
    return LANGUAGE_EXTENSIONS.get(suffix)


def analyze_repository(repository_url: str, token: str | None = None) -> dict[str, object]:
    owner, repository_name = parse_repository_url(repository_url)
    warnings: list[str] = []
    with httpx.Client(timeout=httpx.Timeout(12.0), follow_redirects=False) as client:
        repository_data = _request_json(client, f"/repos/{owner}/{repository_name}", token)
        if not isinstance(repository_data, dict):
            raise RepositoryError("GitHub returned invalid repository metadata.", 502)
        default_branch = repository_data.get("default_branch")
        if not isinstance(default_branch, str) or not default_branch:
            warnings.append("This repository is empty and has no default branch to analyze.")
            return _repository_result(
                repository_data,
                owner,
                repository_name,
                repository_url,
                None,
                [],
                [],
                [],
                warnings,
            )
        branch_path = httpx.QueryParams({"recursive": "1"})
        encoded_branch = quote(default_branch, safe="")
        tree_payload = _request_json(
            client,
            f"/repos/{owner}/{repository_name}/git/trees/{encoded_branch}?{branch_path}",
            token,
        )
        if not isinstance(tree_payload, dict):
            raise RepositoryError("GitHub returned invalid source-tree data.", 502)
        entries = tree_payload.get("tree", [])
        if not isinstance(entries, list):
            raise RepositoryError("GitHub returned invalid source-tree data.", 502)
        if len(entries) > MAX_TREE_ENTRIES:
            raise RepositoryError(
                f"Repository contains more than {MAX_TREE_ENTRIES} files; analysis is capped for safety.",
                413,
            )
        if tree_payload.get("truncated"):
            warnings.append("GitHub truncated the repository tree; only returned files were considered.")

        languages: set[str] = set()
        python_entries: list[dict[str, object]] = []
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("type") != "blob":
                continue
            path = entry.get("path")
            if not isinstance(path, str) or not _safe_repo_path(path):
                continue
            language = _path_language(path)
            if language:
                languages.add(language)
            if language == "Python":
                python_entries.append(entry)

        if len(python_entries) > MAX_PYTHON_FILES:
            warnings.append(f"Only the first {MAX_PYTHON_FILES} Python files were analyzed.")
            python_entries = python_entries[:MAX_PYTHON_FILES]

        analyzed_files: list[str] = []
        findings: list[Finding] = []
        total_downloaded = 0
        for entry in python_entries:
            path = entry.get("path")
            sha = entry.get("sha")
            size = entry.get("size", 0)
            if not isinstance(path, str) or not isinstance(sha, str):
                continue
            if not isinstance(size, int) or size > MAX_FILE_BYTES:
                warnings.append(f"Skipped {path}: file is larger than the 200 KB per-file limit.")
                continue
            if total_downloaded + size > MAX_REPOSITORY_BYTES:
                warnings.append("Stopped reading files after reaching the 2 MB repository source limit.")
                break
            content_payload = _request_json(
                client, f"/repos/{owner}/{repository_name}/git/blobs/{sha}", token
            )
            if not isinstance(content_payload, dict) or content_payload.get("encoding") != "base64":
                warnings.append(f"Skipped {path}: GitHub did not provide decodable source content.")
                continue
            content = content_payload.get("content")
            if not isinstance(content, str):
                warnings.append(f"Skipped {path}: GitHub returned no file content.")
                continue
            try:
                source = base64.b64decode(content, validate=False).decode("utf-8")
            except (ValueError, UnicodeDecodeError):
                warnings.append(f"Skipped {path}: file is not valid UTF-8 Python source.")
                continue
            source_size = len(source.encode("utf-8"))
            if source_size > MAX_FILE_BYTES:
                warnings.append(f"Skipped {path}: decoded file exceeds the 200 KB per-file limit.")
                continue
            total_downloaded += source_size
            analyzed_files.append(path)
            findings.extend(analyze_python_file(source, path))

    if not languages:
        warnings.append("No supported source files were found in this repository.")
    elif not analyzed_files:
        warnings.append("No eligible Python files were found. Other detected languages are identified but not analyzed.")

    raw_languages = repository_data.get("languages")
    language_list = sorted(languages)
    if isinstance(raw_languages, dict):
        language_list = sorted(
            {
                GITHUB_LANGUAGE_NAMES[str(name).lower()]
                for name in raw_languages
                if str(name).lower() in GITHUB_LANGUAGE_NAMES
            }
            | languages
        )

    return _repository_result(
        repository_data,
        owner,
        repository_name,
        repository_url,
        default_branch,
        language_list,
        analyzed_files,
        findings,
        warnings,
    )


def _repository_result(
    repository_data: dict[str, object],
    owner: str,
    repository_name: str,
    repository_url: str,
    default_branch: str | None,
    languages: list[str],
    analyzed_files: list[str],
    findings: list[Finding],
    warnings: list[str],
) -> dict[str, object]:
    return {
        "status": "success",
        "repository": {
            "name": repository_data.get("full_name", f"{owner}/{repository_name}"),
            "url": repository_data.get("html_url", repository_url),
            "description": repository_data.get("description"),
            "default_branch": default_branch,
            "stars": repository_data.get("stargazers_count", 0),
        },
        "languages": languages,
        "files_analyzed": analyzed_files,
        "total_files_analyzed": len(analyzed_files),
        "findings": [finding.model_dump(mode="json") for finding in findings],
        "summary": summarize_findings(findings),
        "warnings": warnings,
        "ai_explanations_available": bool(os.getenv("OPENAI_API_KEY")),
    }


def summarize_findings(findings: list[Finding]) -> dict[str, int]:
    return {
        "total": len(findings),
        "critical": sum(item.severity.value == "Critical" for item in findings),
        "high": sum(item.severity.value == "High" for item in findings),
        "medium": sum(item.severity.value == "Medium" for item in findings),
        "low": sum(item.severity.value == "Low" for item in findings),
        "informational": sum(item.severity.value == "Informational" for item in findings),
    }
