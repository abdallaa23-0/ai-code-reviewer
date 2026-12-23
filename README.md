# AI Code Reviewer

An evidence-based code review project for public GitHub repositories. The public GitHub Pages site is a lightweight, browser-only scanner; the separate FastAPI backend provides the full Python AST, Ruff, Bandit, and optional AI workflow.

The public website does not require visitors to sign in. It reads public repository data from GitHub and never executes source code.

## Features

### GitHub Pages website

- Accepts public GitHub repository URLs and displays repository metadata and detected languages.
- Fetches repository metadata and file listings from the GitHub API, then downloads a bounded number of Python files from GitHub's raw-content host to conserve anonymous API requests.
- Checks for possible hardcoded credentials and `eval()` call patterns in the browser.
- Displays file paths, line numbers, code snippets, suggested fixes, and rule-based explanations.
- Includes severity/analyzer filters, search, recent scans, and summary cards.
- Needs no backend, account, API key, or sign-in.

The Pages scanner is intentionally limited: it uses simple pattern checks, not a Python parser. It does **not** check syntax or run Python AST, Ruff, Bandit, or AI. It can miss issues and its matches need human review. GitHub's shared anonymous API rate limits still apply, but the scanner checks remaining quota before starting.

### FastAPI backend

- `GET /` health/home endpoint.
- `POST /analyze` analyzes submitted Python source.
- `POST /analyze/repository` retrieves and analyzes a public repository.
- `POST /explain` optionally explains an existing finding with an LLM.
- Python AST, Ruff, and Bandit findings use a consistent schema and are deduplicated.
- Source code is never executed; repository file count and source sizes are bounded.
- AI is optional. Without an OpenAI key, the backend uses static explanations.

## Architecture

```text
Public site (GitHub Pages)
React + TypeScript + Vite
        |
        +--> GitHub REST API (quota, metadata, file tree)
        |
        +--> raw.githubusercontent.com (bounded source files)
                    |
                    v
            Bounded browser pattern checks
              - possible hardcoded credentials
              - possible eval() calls

Local/full-analysis API (separate service)
FastAPI
  - Python AST checks
  - Ruff and Bandit
  - optional OpenAI explanations
```

GitHub Pages only hosts static files; it cannot run FastAPI. The frontend deployed there is a standalone browser scanner. The backend remains available for local use or separate hosting, but the public Pages site does not send source code to it.

## GitHub Pages deployment

The repository includes a GitHub Actions workflow at `.github/workflows/deploy-pages.yml`. It builds the frontend with the correct `/ai-code-reviewer/` path, requests Pages enablement, and deploys on pushes to `main`. If GitHub blocks automatic enablement, select **GitHub Actions** under **Settings → Pages → Build and deployment**, then rerun the workflow.

1. In the GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment**, choose **GitHub Actions** as the source.
3. Push a change to `main` (or manually run **Deploy frontend to GitHub Pages** from the **Actions** tab).
4. Once the workflow succeeds, the public site is available at:

   **https://abdallaa23-0.github.io/ai-code-reviewer/**

Visitors can open the site without a GitHub account. The repository owner needs access to repository settings to enable Pages the first time.

## Screenshots

Add current screenshots here after deployment:

![Dashboard screenshot placeholder](docs/screenshots/dashboard.png)

![Findings screenshot placeholder](docs/screenshots/findings.png)

## Run locally

### Browser scanner

Requirements: Node.js 20+ and npm.

```powershell
cd frontend
npm install
npm run dev
```

Open the Vite URL shown in the terminal (normally `http://localhost:5173`). The browser scanner works without starting the backend.

### Full-analysis backend

Requirements: Python 3.10+.

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

The API runs at `http://localhost:8000`; interactive documentation is at `http://localhost:8000/docs`. On PowerShell, invoking the virtual environment's `python.exe` directly avoids needing to activate it or change the execution policy.

## Environment variables

Copy `.env.example` to `.env` for backend configuration. Do not commit real keys.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | No | Optional token for higher GitHub API limits when using the backend. |
| `OPENAI_API_KEY` | No | Enables on-demand backend AI explanations. Never put this in frontend code or a GitHub Pages secret exposed to a build. |
| `OPENAI_MODEL` | No | OpenAI chat-completions model; defaults to `gpt-4o-mini`. |
| `FRONTEND_ORIGINS` | No | Comma-separated browser origins allowed to call the backend. |

The GitHub Pages scanner does not use a GitHub token or an OpenAI key. Do not add a private token to the frontend: built frontend code is public.

## Example usage

Paste a public repository URL into the website, for example:

```text
https://github.com/psf/requests
```

Call the full-analysis backend directly:

```powershell
curl.exe -X POST http://localhost:8000/analyze/repository `
  -H "Content-Type: application/json" `
  -d '{"repository_url":"https://github.com/psf/requests"}'
```

Analyze inline Python with the compatibility endpoint:

```powershell
curl.exe -X POST http://localhost:8000/analyze `
  -H "Content-Type: application/json" `
  -d '{"code":"password = \"replace-me\"\neval(user_input)"}'
```

## Safety limits

- The Pages scanner considers up to 10,000 repository tree entries, 10 Python files, 100 KB per file, and 1 MB of source in total.
- The backend applies its own limits: up to 40 Python files, 200 KB per file, and 2 MB of source in total.
- Both skip common generated/dependency directories. No submitted or retrieved code is executed.
- Browser findings are heuristic pattern matches, not proof of a vulnerability.

## Tests

Run backend tests and linting from the `backend` directory:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check app tests main.py
```

The GitHub API tests use mocked responses and do not require a GitHub token or network access. The Pages workflow runs the TypeScript/Vite production build before deployment.

## Docker

From the repository root:

```powershell
Copy-Item .env.example .env
docker compose up --build
```

The browser scanner is available at `http://localhost:3000`; the backend API docs are at `http://localhost:8000/docs`. The scanner uses GitHub directly and remains functional even if the backend is stopped.

## Future improvements

- Add a separately hosted, rate-limited backend for full analyzer coverage on the public site.
- Add browser-side parsing or additional analyzers with clear accuracy and resource limits.
- Add frontend tests and end-to-end browser tests.
- Add SARIF export and pull-request integration.
