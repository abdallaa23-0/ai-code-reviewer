from __future__ import annotations

import base64

import httpx
import pytest
from fastapi.testclient import TestClient

from app import github
from app.main import app

client = TestClient(app)


def test_home_endpoint() -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert "running" in response.json()["message"]


def test_syntax_error_is_reported_without_running_tools() -> None:
    response = client.post("/analyze", json={"code": "def broken(:\n    pass"})
    assert response.status_code == 200
    assert response.json()["status"] == "error"
    finding = response.json()["findings"][0]
    assert finding["title"] == "Python syntax error"
    assert finding["severity"] == "High"
    assert finding["line_number"] == 1


def test_hardcoded_password_is_reported() -> None:
    response = client.post("/analyze", json={"code": 'password = "plain-text-secret"\n'})
    assert response.status_code == 200
    matches = [
        finding
        for finding in response.json()["findings"]
        if "password" in finding["title"].lower()
    ]
    assert len(matches) == 1
    assert matches[0]["tool"] in {"Python AST", "Python AST + Bandit"}
    assert matches[0]["suggested_fix"]


def test_eval_is_reported_once_across_ast_and_bandit() -> None:
    response = client.post("/analyze", json={"code": "result = eval(user_input)\n"})
    assert response.status_code == 200
    matches = [finding for finding in response.json()["findings"] if "eval" in finding["title"].lower()]
    assert len(matches) == 1
    assert "Python AST" in matches[0]["tool"]


def test_ruff_finding_is_standardized() -> None:
    response = client.post("/analyze", json={"code": "import os\n"})
    assert response.status_code == 200
    finding = next(item for item in response.json()["findings"] if item["tool"] == "Ruff")
    assert finding["line_number"] == 1
    assert finding["severity"] in {"High", "Medium", "Low", "Informational"}
    assert finding["file_path"] == "snippet.py"


def test_bandit_finding_is_standardized() -> None:
    code = "import subprocess\nsubprocess.call('echo unsafe', shell=True)\n"
    response = client.post("/analyze", json={"code": code})
    assert response.status_code == 200
    finding = next(
        item
        for item in response.json()["findings"]
        if "Bandit" in item["tool"] and item["line_number"] == 2
    )
    assert finding["severity"] in {"High", "Medium", "Low"}
    assert finding["description"]


def test_multiple_files_and_path_traversal_validation() -> None:
    response = client.post(
        "/analyze",
        json={"files": [{"path": "src/good.py", "code": "answer = 42\n"}]},
    )
    assert response.status_code == 200
    assert response.json()["files_analyzed"] == ["src/good.py"]
    rejected = client.post(
        "/analyze",
        json={"files": [{"path": "../secret.py", "code": "pass\n"}]},
    )
    assert rejected.status_code == 422
    windows_path = client.post(
        "/analyze",
        json={"files": [{"path": "C:\\secret.py", "code": "pass\n"}]},
    )
    assert windows_path.status_code == 422


def test_code_size_validation() -> None:
    response = client.post("/analyze", json={"code": "x" * 100_001})
    assert response.status_code == 422


def test_invalid_repository_url_is_rejected() -> None:
    response = client.post(
        "/analyze/repository", json={"repository_url": "https://example.com/owner/repo"}
    )
    assert response.status_code == 400


def _mock_github(monkeypatch: pytest.MonkeyPatch, empty: bool = False) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/demo/sample":
            return httpx.Response(
                200,
                json={
                    "full_name": "demo/sample",
                    "html_url": "https://github.com/demo/sample",
                    "description": "Sample repository",
                    "default_branch": None if empty else "main",
                    "stargazers_count": 3,
                    "languages": {"Python": 200},
                },
            )
        if request.url.path == "/repos/demo/sample/git/trees/main":
            return httpx.Response(
                200,
                json={
                    "tree": []
                    if empty
                    else [
                        {
                            "path": "src/app.py",
                            "type": "blob",
                            "sha": "abc123",
                            "size": 20,
                        },
                        {
                            "path": "assets/logo.png",
                            "type": "blob",
                            "sha": "ignored",
                            "size": 10,
                        },
                    ]
                },
            )
        if request.url.path == "/repos/demo/sample/git/blobs/abc123":
            contents = base64.b64encode(b'password = "secret"\n').decode()
            return httpx.Response(200, json={"encoding": "base64", "content": contents})
        return httpx.Response(404, json={"message": "not found"})

    transport = httpx.MockTransport(handler)
    client_class = httpx.Client
    monkeypatch.setattr(
        github.httpx,
        "Client",
        lambda **kwargs: client_class(transport=transport, **kwargs),
    )


def test_github_repository_analysis(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_github(monkeypatch)
    response = client.post(
        "/analyze/repository",
        json={"repository_url": "https://github.com/demo/sample"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["repository"]["name"] == "demo/sample"
    assert payload["languages"] == ["Python"]
    assert payload["files_analyzed"] == ["src/app.py"]
    assert payload["summary"]["high"] >= 1


def test_empty_repository_is_a_successful_empty_analysis(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_github(monkeypatch, empty=True)
    response = client.post(
        "/analyze/repository",
        json={"repository_url": "https://github.com/demo/sample"},
    )
    assert response.status_code == 200
    assert response.json()["findings"] == []
    assert response.json()["summary"]["total"] == 0
    assert response.json()["warnings"]


def test_unsupported_language_is_identified_but_not_analyzed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client_class = httpx.Client

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/demo/sample":
            return httpx.Response(
                200,
                json={
                    "full_name": "demo/sample",
                    "html_url": "https://github.com/demo/sample",
                    "description": None,
                    "default_branch": "main",
                    "stargazers_count": 0,
                    "languages": {"JavaScript": 100},
                },
            )
        if request.url.path == "/repos/demo/sample/git/trees/main":
            return httpx.Response(
                200,
                json={"tree": [{"path": "src/index.js", "type": "blob", "size": 20}]},
            )
        return httpx.Response(404, json={"message": "unexpected request"})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        github.httpx,
        "Client",
        lambda **kwargs: client_class(transport=transport, **kwargs),
    )
    response = client.post(
        "/analyze/repository",
        json={"repository_url": "https://github.com/demo/sample"},
    )
    assert response.status_code == 200
    assert response.json()["languages"] == ["JavaScript"]
    assert response.json()["files_analyzed"] == []
    assert any("not analyzed" in warning for warning in response.json()["warnings"])


def test_github_not_found_and_rate_limit_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    client_class = httpx.Client

    def failing_client(status: int, headers: dict[str, str] | None = None):
        transport = httpx.MockTransport(
            lambda request: httpx.Response(status, headers=headers or {}, json={"message": "error"})
        )
        return lambda **kwargs: client_class(transport=transport, **kwargs)

    monkeypatch.setattr(github.httpx, "Client", failing_client(404))
    missing = client.post(
        "/analyze/repository", json={"repository_url": "https://github.com/demo/missing"}
    )
    assert missing.status_code == 404

    monkeypatch.setattr(
        github.httpx,
        "Client",
        failing_client(403, {"X-RateLimit-Remaining": "0"}),
    )
    limited = client.post(
        "/analyze/repository", json={"repository_url": "https://github.com/demo/sample"}
    )
    assert limited.status_code == 429


def test_github_network_error_is_reported_as_gateway_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client_class = httpx.Client

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        github.httpx,
        "Client",
        lambda **kwargs: client_class(transport=transport, **kwargs),
    )
    response = client.post(
        "/analyze/repository",
        json={"repository_url": "https://github.com/demo/sample"},
    )
    assert response.status_code == 502
    assert "connect to GitHub" in response.json()["detail"]


def test_explanation_falls_back_without_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    response = client.post(
        "/explain",
        json={
            "finding": {
                "file_path": "app.py",
                "title": "Use of eval()",
                "description": "eval may execute untrusted source.",
                "severity": "High",
                "line_number": 2,
                "tool": "Python AST",
                "suggested_fix": "Use a safe parser.",
                "code_snippet": "eval(input())",
            }
        },
    )
    assert response.status_code == 200
    assert response.json()["provider"] == "static"
    assert response.json()["available"] is False
    assert "safe parser" in response.json()["explanation"]
