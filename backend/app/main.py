from __future__ import annotations

import os

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.analysis import AnalysisToolError, analyze_python_file
from app.explanations import explain_finding
from app.github import RepositoryError, analyze_repository, summarize_findings
from app.models import (
    CodeRequest,
    ExplainRequest,
    Finding,
    RepositoryRequest,
    finding_to_legacy_dict,
)

app = FastAPI(
    title="AI Code Reviewer API",
    description="Evidence-based static analysis for Python source and public GitHub repositories.",
    version="1.0.0",
)
allowed_origins = os.getenv(
    "FRONTEND_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
).split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def home() -> dict[str, str]:
    return {"message": "AI Code Reviewer API is running!", "docs": "/docs"}


def _analyze_sources(sources: list[tuple[str, str]]) -> list[Finding]:
    findings: list[Finding] = []
    try:
        for path, code in sources:
            findings.extend(analyze_python_file(code, path))
    except AnalysisToolError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return findings


@app.post("/analyze")
def analyze_code(request: CodeRequest) -> dict[str, object]:
    sources = (
        [("snippet.py", request.code)]
        if request.code is not None
        else [(item.path, item.code) for item in request.files or []]
    )
    findings = _analyze_sources(sources)
    return {
        "status": (
            "error"
            if any(finding.title == "Python syntax error" for finding in findings)
            else "success"
        ),
        "files_analyzed": [path for path, _ in sources],
        "summary": summarize_findings(findings),
        "findings": [finding_to_legacy_dict(finding) for finding in findings],
    }


@app.post("/analyze/repository")
def analyze_github_repository(request: RepositoryRequest) -> dict[str, object]:
    try:
        return analyze_repository(request.repository_url, os.getenv("GITHUB_TOKEN"))
    except RepositoryError as error:
        raise HTTPException(status_code=error.status_code, detail=str(error)) from error
    except AnalysisToolError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@app.post("/explain")
def explain(request: ExplainRequest) -> dict[str, object]:
    return explain_finding(request)
