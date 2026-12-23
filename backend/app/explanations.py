from __future__ import annotations

import os

import httpx

from app.models import ExplainRequest


def explain_finding(request: ExplainRequest) -> dict[str, object]:
    finding = request.finding
    api_key = os.getenv("OPENAI_API_KEY")
    fallback = {
        "provider": "static",
        "available": False,
        "explanation": (
            f"{finding.description} "
            f"Practical next step: {finding.suggested_fix or 'Review this finding and verify the affected code.'}"
        ),
        "impact": "The static-analysis finding points to a code pattern that should be reviewed before release.",
        "suggested_fix": finding.suggested_fix,
        "code_snippet": None,
    }
    if not api_key:
        return fallback

    model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    code_context = request.code_context or finding.code_snippet or "(No source excerpt available.)"
    prompt = (
        "Explain only the supplied static-analysis finding and source evidence. Do not invent "
        "additional vulnerabilities or claim behavior not demonstrated by the evidence. "
        "Return concise JSON with keys explanation, impact, suggested_fix, corrected_code. "
        "Use null for corrected_code when a safe correction cannot be inferred.\n\n"
        f"Finding: {finding.title}\n"
        f"Description: {finding.description}\n"
        f"Severity: {finding.severity.value}\n"
        f"Analyzer: {finding.tool}\n"
        f"Suggested fix from analyzer: {finding.suggested_fix or 'None'}\n"
        f"Source evidence:\n{code_context}"
    )
    try:
        response = httpx.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}"},
            json={
                "model": model,
                "temperature": 0.1,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": "You are a careful code-review explanation assistant."},
                    {"role": "user", "content": prompt},
                ],
            },
            timeout=20,
        )
        response.raise_for_status()
        choices = response.json().get("choices", [])
        content = choices[0]["message"]["content"]
        import json

        explanation = json.loads(content)
        return {
            "provider": "openai",
            "available": True,
            "explanation": str(explanation.get("explanation", fallback["explanation"])),
            "impact": str(explanation.get("impact", fallback["impact"])),
            "suggested_fix": str(explanation.get("suggested_fix", finding.suggested_fix or "")),
            "code_snippet": explanation.get("corrected_code"),
        }
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError):
        return {
            **fallback,
            "unavailable_reason": "AI explanations could not be generated right now; showing the static finding details.",
        }
