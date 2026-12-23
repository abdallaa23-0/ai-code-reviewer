# AI Code Reviewer

An evidence-based code review dashboard for public GitHub repositories. It combines deterministic Python static analysis with optional AI explanations so developers can understand actionable code-quality and security findings without executing repository code.

## The problem

Security and quality issues can be difficult to spot during a quick review, and tool output is often hard to interpret. AI Code Reviewer gathers established static-analysis results in one place, points to the exact file and line, and can explain a finding in plain language. The analyzers establish what was detected; the optional language model only explains those results.

## Features

- Analyze Python source submitted directly or retrieved from a public GitHub repository.
- Review multiple Python files with Python AST checks, Ruff, and Bandit.
- Detect invalid Python syntax, hardcoded password/secret assignments, and dangerous `eval()` calls.
- Standardize findings with severity, file path, line number, analyzer, description, and a suggested fix.
- Deduplicate overlapping findings from different analyzers.
- Identify common source languages; Python is the currently supported analysis language.
- Browse and filter findings by severity, analyzer, and search text.
- Request a plain-language explanation and possible correction for an existing finding.
- Work without an LLM key: the application shows analyzer-backed static guidance and labels AI explanations as unavailable.
- Bound repository files and source sizes; never execute submitted code.

## Architecture

```text
React + TypeScript + Vite + Tailwind
                 |
                 | JSON over HTTP
                 v
        FastAPI application
        ├── Pydantic request validation
        ├── GitHub API client (repository metadata, tree, selected blobs)
        ├── Python AST checks
        ├── Ruff and Bandit subprocess analyzers
        └── Optional OpenAI explanation endpoint
```

The frontend is responsible for submitting a repository URL, showing analysis summaries, and filtering findings. The backend validates input, fetches only eligible source files from fixed GitHub API endpoints, runs static analyzers in bounded subprocesses, and returns structured JSON. Findings are not persisted by the backend. AI explanation requests are made only when a user asks to explain a finding; source context is sent to the configured model for that request.

Repository analysis currently inspects `.py` files only. Other supported source extensions are identified and displayed but are not analyzed. The backend does not clone repositories, download archives, or fetch images, binaries, dependencies, or generated files.

### Safety and service limits

- Python code submitted to `/analyze` is limited to 100 KB per file, 40 files, and 2 MB total.
- Repository analysis considers at most 10,000 tree entries and 40 Python files, with 200 KB per file and 2 MB of source content total.
- Generated/dependency folders such as `node_modules`, `vendor`, `dist`, and `site-packages` are skipped.
- Ruff and Bandit run with subprocess timeouts. Source is written to a temporary file only for static analysis and is never executed.
- GitHub URLs must use `https://github.com/{owner}/{repo}`. A `GITHUB_TOKEN` is optional and can improve the unauthenticated API rate limit.

## Screenshots

Add current screenshots here when publishing the project:

![Dashboard screenshot placeholder](docs/screenshots/dashboard.png)

![Findings screenshot placeholder](docs/screenshots/findings.png)

## Run locally

### Requirements

- Python 3.10 or newer
- Node.js 20 or newer and npm
- Optional: a GitHub personal access token and an OpenAI API key

### Backend (Windows PowerShell)

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload
```

The backend runs at `http://localhost:8000`; interactive API documentation is at `http://localhost:8000/docs`. From the `backend` directory, the compatibility command `python -m uvicorn main:app --reload` is also supported.

### Frontend

In another terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Set `VITE_API_URL` before starting/building if the backend is hosted somewhere other than `http://localhost:8000`. Vite reads this variable at build time.

### Environment variables

Copy `.env.example` to `.env` at the repository root and set only the values you need:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | No | Optional token used for public GitHub API requests and higher rate limits. |
| `OPENAI_API_KEY` | No | Enables on-demand AI explanations. Never expose this in frontend code. |
| `OPENAI_MODEL` | No | OpenAI chat-completions model; defaults to `gpt-4o-mini`. |
| `FRONTEND_ORIGINS` | No | Comma-separated browser origins accepted by the API. |
| `VITE_API_URL` | No | Backend base URL compiled into the frontend. |

Without `OPENAI_API_KEY`, static analysis still works and the explanation panel clearly indicates that AI is unavailable.

## Example usage

Analyze a repository from the dashboard by entering a public URL such as:

```text
https://github.com/psf/requests
```

Or call the backend directly:

```powershell
curl.exe -X POST http://localhost:8000/analyze/repository `
  -H "Content-Type: application/json" `
  -d '{"repository_url":"https://github.com/psf/requests"}'
```

Analyze inline Python while preserving the original endpoint:

```powershell
curl.exe -X POST http://localhost:8000/analyze `
  -H "Content-Type: application/json" `
  -d '{"code":"password = \"do-not-store-this\"\neval(user_input)"}'
```

For local PowerShell runs, set optional backend secrets in the same terminal before starting Uvicorn:

```powershell
$env:GITHUB_TOKEN = "your-github-token"
$env:OPENAI_API_KEY = "your-openai-api-key"
```

The repository endpoint returns metadata, detected languages, analyzed paths, warnings, findings, and severity totals. Each finding includes `file_path`, `title`, `description`, `severity`, `line_number`, `tool`, and `suggested_fix` (when available).

## Tests

From the repository root on Windows:

```powershell
cd backend
python -m pip install -r requirements.txt
python -m pytest -q
python -m ruff check app tests main.py
```

The GitHub API tests use mocked responses and do not require a GitHub token or network access.

## Docker

Docker and Docker Compose can start both services from the repository root:

```powershell
Copy-Item .env.example .env
docker compose up --build
```

Open the frontend at `http://localhost:3000` and the API docs at `http://localhost:8000/docs`. Add API keys to the local `.env` file only; it is ignored by Git.

## Deploy publicly on Render

The root `render.yaml` defines a public FastAPI web service and a static React site. To deploy:

1. Sign in to [Render](https://dashboard.render.com/).
2. Choose **New > Blueprint**, connect `abdallaa23-0/ai-code-reviewer`, and select the `main` branch.
3. Review the two services in `render.yaml` and deploy the Blueprint.
4. Open the `ai-code-reviewer-web` service URL from the Render dashboard when both services finish deploying.

The frontend gets the backend's public Render URL at build time. The backend accepts browser requests from any origin because this is a public, unauthenticated demo API; CORS is not an access-control mechanism. No GitHub or OpenAI token is configured by default. Without an OpenAI key, explanations use the static fallback. Do not add a personal OpenAI key to this public API until authentication and request limits are in place, because visitors could otherwise consume your API quota. Render's free web service may sleep when idle, so the first request can take longer.

## Future improvements

- Add static analyzers for additional languages after defining their supported findings and security limits.
- Add background jobs and progress updates for larger repositories.
- Persist opt-in analysis history with a database and retention controls.
- Add analyzer configuration, SARIF export, and pull-request integration.
- Add frontend component tests, API authentication/rate limits, and end-to-end browser tests.
