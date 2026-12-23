from __future__ import annotations

import ast
import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Iterable

from app.models import Finding, Severity

TOOL_TIMEOUT_SECONDS = 20


class AnalysisToolError(RuntimeError):
    """Raised when an external static-analysis tool cannot complete reliably."""


def _run_tool(command: list[str], code: str, tool: str) -> str:
    temporary_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", suffix=".py", encoding="utf-8", newline="\n", delete=False
        ) as source_file:
            source_file.write(code)
            temporary_path = source_file.name
        result = subprocess.run(
            [*command, temporary_path],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=TOOL_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise AnalysisToolError(f"{tool} could not analyze the submitted source: {error}") from error
    finally:
        if temporary_path is not None:
            try:
                os.remove(temporary_path)
            except OSError as error:
                raise AnalysisToolError(f"Could not remove temporary analysis file: {error}") from error
    if result.returncode not in (0, 1):
        detail = result.stderr.strip()[:500] or f"exit code {result.returncode}"
        raise AnalysisToolError(f"{tool} failed: {detail}")
    return result.stdout


def _literal_string(node: ast.expr) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, str) and bool(node.value.strip())


def _targets_password(target: ast.expr) -> bool:
    if isinstance(target, ast.Name):
        return "password" in target.id.lower() or "secret" in target.id.lower()
    if isinstance(target, (ast.Tuple, ast.List)):
        return any(_targets_password(item) for item in target.elts)
    return False


def _syntax_finding(code: str, path: str, error: SyntaxError) -> Finding:
    lines = code.splitlines()
    line_number = error.lineno or 1
    snippet = lines[line_number - 1].strip() if line_number <= len(lines) else None
    return Finding(
        file_path=path,
        title="Python syntax error",
        description=error.msg,
        severity=Severity.HIGH,
        line_number=line_number,
        tool="Python AST",
        suggested_fix="Correct the syntax at this line so Python can parse the file.",
        code_snippet=snippet,
    )


def _ast_findings(tree: ast.AST, code: str, path: str) -> list[Finding]:
    lines = code.splitlines()
    findings: list[Finding] = []
    for node in ast.walk(tree):
        value: ast.expr | None = None
        targets: Iterable[ast.expr] = ()
        if isinstance(node, ast.Assign):
            value, targets = node.value, node.targets
        elif isinstance(node, ast.AnnAssign):
            value, targets = node.value, (node.target,)
        if (
            value is not None
            and _literal_string(value)
            and any(_targets_password(target) for target in targets)
        ):
            line_number = node.lineno
            findings.append(
                Finding(
                    file_path=path,
                    title="Hardcoded password or secret",
                    description="A non-empty credential is assigned directly in source code.",
                    severity=Severity.HIGH,
                    line_number=line_number,
                    tool="Python AST",
                    suggested_fix=(
                        "Load the value from a secret manager or environment variable, "
                        "and rotate the exposed credential."
                    ),
                    code_snippet=lines[line_number - 1].strip(),
                )
            )
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "eval":
            line_number = node.lineno
            findings.append(
                Finding(
                    file_path=path,
                    title="Use of eval()",
                    description="eval() interprets a string as Python code and may execute attacker-controlled input.",
                    severity=Severity.HIGH,
                    line_number=line_number,
                    tool="Python AST",
                    suggested_fix="Replace eval() with a safe parser or an explicit mapping of allowed operations.",
                    code_snippet=lines[line_number - 1].strip(),
                )
            )
    return findings


def _ruff_severity(code: str) -> Severity:
    if code.startswith(("E9", "F63", "F7", "F82")):
        return Severity.HIGH
    if code.startswith(("S", "B")):
        return Severity.MEDIUM
    return Severity.LOW


def _ruff_findings(code: str, path: str) -> list[Finding]:
    output = _run_tool([sys.executable, "-m", "ruff", "check", "--output-format", "json"], code, "Ruff")
    try:
        issues = json.loads(output or "[]")
    except json.JSONDecodeError as error:
        raise AnalysisToolError(f"Ruff returned invalid JSON: {error}") from error
    lines = code.splitlines()
    findings = []
    for issue in issues:
        line_number = issue.get("location", {}).get("row")
        rule = issue.get("code", "Ruff")
        findings.append(
            Finding(
                file_path=path,
                title=issue.get("message", "Static analysis finding"),
                description=f"Ruff rule {rule}: {issue.get('message', 'Static analysis finding')}",
                severity=_ruff_severity(rule),
                line_number=line_number,
                tool="Ruff",
                suggested_fix=f"Review Ruff rule {rule} and apply the recommended correction.",
                code_snippet=lines[line_number - 1].strip()
                if isinstance(line_number, int) and line_number <= len(lines)
                else None,
            )
        )
    return findings


def _bandit_severity(value: str) -> Severity:
    return {
        "HIGH": Severity.HIGH,
        "MEDIUM": Severity.MEDIUM,
        "LOW": Severity.LOW,
    }.get(value.upper(), Severity.INFORMATIONAL)


def _bandit_findings(code: str, path: str) -> list[Finding]:
    output = _run_tool(
        [sys.executable, "-m", "bandit", "-f", "json", "-q"],
        code,
        "Bandit",
    )
    try:
        issues = json.loads(output or '{"results":[]}')
    except json.JSONDecodeError as error:
        raise AnalysisToolError(f"Bandit returned invalid JSON: {error}") from error
    lines = code.splitlines()
    findings = []
    for issue in issues.get("results", []):
        line_number = issue.get("line_number")
        findings.append(
            Finding(
                file_path=path,
                title=issue.get("test_name", "Security finding").replace("_", " "),
                description=issue.get("issue_text", "Bandit detected a potential security concern."),
                severity=_bandit_severity(issue.get("issue_severity", "")),
                line_number=line_number,
                tool="Bandit",
                suggested_fix="Review the security finding and use a safer alternative.",
                code_snippet=lines[line_number - 1].strip()
                if isinstance(line_number, int) and line_number <= len(lines)
                else None,
            )
        )
    return findings


def _deduplicate(findings: list[Finding]) -> list[Finding]:
    unique: dict[tuple[str, int | None, str], Finding] = {}
    severity_rank = {
        Severity.INFORMATIONAL: 0,
        Severity.LOW: 1,
        Severity.MEDIUM: 2,
        Severity.HIGH: 3,
        Severity.CRITICAL: 4,
    }
    for finding in findings:
        title = finding.title.lower()
        if "eval" in title:
            title = "eval"
        elif "password" in title or "credential" in title or "secret" in title:
            title = "hardcoded-credential"
        key = (finding.file_path, finding.line_number, title)
        existing = unique.get(key)
        if existing is None:
            unique[key] = finding
            continue
        tools = list(dict.fromkeys(existing.tool.split(" + ") + finding.tool.split(" + ")))
        preferred = (
            finding
            if severity_rank[finding.severity] > severity_rank[existing.severity]
            else existing
        )
        unique[key] = preferred.model_copy(update={"tool": " + ".join(tools)})
    return sorted(
        unique.values(),
        key=lambda item: (
            item.file_path,
            item.line_number or 0,
            item.title.lower(),
        ),
    )


def analyze_python_file(code: str, path: str) -> list[Finding]:
    try:
        tree = ast.parse(code, filename=path)
    except SyntaxError as error:
        return [_syntax_finding(code, path, error)]
    findings = _ast_findings(tree, code, path)
    findings.extend(_ruff_findings(code, path))
    findings.extend(_bandit_findings(code, path))
    return _deduplicate(findings)
