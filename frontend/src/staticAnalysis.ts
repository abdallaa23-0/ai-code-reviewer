import type { AnalysisResult, Explanation, Finding } from "./types";

const GITHUB_API = "https://api.github.com";
const MAX_TREE_ENTRIES = 10_000;
const MAX_PYTHON_FILES = 10;
const MAX_FILE_BYTES = 100_000;
const MAX_SOURCE_BYTES = 1_000_000;
const MAX_CONCURRENT_REQUESTS = 4;
const REQUEST_TIMEOUT_MS = 15_000;
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".venv",
  "build",
  "dist",
  "node_modules",
  "site-packages",
  "vendor",
]);
const LANGUAGE_EXTENSIONS: Record<string, string> = {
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
};
const GITHUB_LANGUAGE_NAMES: Record<string, string> = {
  c: "C",
  "c#": "C#",
  "c++": "C++",
  go: "Go",
  java: "Java",
  javascript: "JavaScript",
  kotlin: "Kotlin",
  php: "PHP",
  python: "Python",
  ruby: "Ruby",
  rust: "Rust",
  scala: "Scala",
  shell: "Shell",
  typescript: "TypeScript",
};

interface GitHubRepository {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  default_branch?: unknown;
  stargazers_count?: unknown;
  language?: unknown;
}

interface GitHubTree {
  tree?: unknown;
  truncated?: unknown;
}

interface GitHubTreeEntry {
  path?: unknown;
  type?: unknown;
  mode?: unknown;
  size?: unknown;
}

interface RepositoryIdentity {
  owner: string;
  repository: string;
  url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRepositoryUrl(value: string): RepositoryIdentity {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid public GitHub repository URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Use a public repository URL in the form https://github.com/owner/repository.");
  }

  let parts: string[];
  try {
    parts = url.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    throw new Error("The repository URL contains invalid path encoding.");
  }

  if (
    parts.length !== 2 ||
    parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part)) ||
    parts.some((part) => part === "." || part === "..")
  ) {
    throw new Error("The URL must point directly to a repository: https://github.com/owner/repository.");
  }

  const [owner, rawRepository] = parts;
  const repository = rawRepository.endsWith(".git")
    ? rawRepository.slice(0, -4)
    : rawRepository;
  if (!owner || !repository) {
    throw new Error("The repository URL must include an owner and repository name.");
  }

  return {
    owner,
    repository,
    url: `https://github.com/${owner}/${repository}`,
  };
}

async function githubGet<T>(endpoint: string): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  let body: string;
  try {
    response = await fetch(`${GITHUB_API}${endpoint}`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    body = await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("GitHub did not respond in time. Please try again.");
    }
    if (error instanceof TypeError) {
      throw new Error(
        "Could not connect to GitHub. Check your connection. If its anonymous API limit is exhausted, wait for the reset and try again.",
      );
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }

  if (response.status === 404) {
    throw new Error("Repository not found or it is not publicly accessible.");
  }
  if (response.status === 403 || response.status === 429) {
    if (
      response.status === 429 ||
      response.headers.get("X-RateLimit-Remaining") === "0" ||
      body.toLowerCase().includes("rate limit")
    ) {
      throw new Error("GitHub's anonymous API rate limit was reached. Please try again later.");
    }
    throw new Error("GitHub denied access to this repository.");
  }
  if (response.status >= 500) {
    throw new Error("GitHub is temporarily unavailable. Please try again.");
  }
  if (!response.ok) {
    throw new Error(`GitHub API request failed with status ${response.status}.`);
  }

  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error("GitHub returned an unreadable response.");
  }
}

async function checkGitHubApiQuota(): Promise<void> {
  const payload = await githubGet<unknown>("/rate_limit");
  const resources = isRecord(payload) ? payload.resources : null;
  const core = isRecord(resources) ? resources.core : null;
  if (
    !isRecord(core) ||
    typeof core.remaining !== "number" ||
    typeof core.reset !== "number"
  ) {
    throw new Error("GitHub returned invalid API rate-limit information.");
  }

  if (core.remaining < 2) {
    const resetAt = new Date(core.reset * 1000);
    const resetTime = Number.isNaN(resetAt.getTime())
      ? "later"
      : resetAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    throw new Error(
      `There aren't enough anonymous GitHub API requests left to scan. The limit resets around ${resetTime}; wait until then and try again.`,
    );
  }
}

async function githubRawGet(
  owner: string,
  repository: string,
  branch: string,
  path: string,
): Promise<string> {
  const rawPath = [owner, repository, ...branch.split("/"), ...path.split("/")]
    .map(encodeURIComponent)
    .join("/");
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`https://raw.githubusercontent.com/${rawPath}`, {
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      window.clearTimeout(timeout);
      throw new Error("GitHub did not respond in time while fetching source.");
    }
    if (error instanceof TypeError) {
      window.clearTimeout(timeout);
      throw new Error("Could not fetch source from GitHub. Check your connection and try again.");
    }
    window.clearTimeout(timeout);
    throw error;
  }

  try {
    if (response.status === 404) {
      throw new Error(`Could not retrieve ${path} from the repository's default branch.`);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new Error("GitHub's source service is temporarily unavailable. Please try again.");
    }
    if (!response.ok) {
      throw new Error(`GitHub source request failed with status ${response.status}.`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const source = await response.text();
      if (new TextEncoder().encode(source).length > MAX_FILE_BYTES) {
        throw new Error(`Skipped ${path}: file is larger than the 100 KB per-file limit.`);
      }
      return source;
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    let source = "";
    let downloadedBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        try {
          source += decoder.decode();
        } catch {
          throw new Error(`Skipped ${path}: source is not valid UTF-8 text.`);
        }
        return source;
      }
      downloadedBytes += value.byteLength;
      if (downloadedBytes > MAX_FILE_BYTES) {
        await reader.cancel();
        throw new Error(`Skipped ${path}: file is larger than the 100 KB per-file limit.`);
      }
      try {
        source += decoder.decode(value, { stream: true });
      } catch {
        await reader.cancel();
        throw new Error(`Skipped ${path}: source is not valid UTF-8 text.`);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("GitHub did not respond in time while fetching source.");
    }
    if (error instanceof TypeError) {
      throw new Error("Could not read source from GitHub. Check your connection and try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function isSafeSourcePath(path: string): boolean {
  const parts = path.split("/");
  return (
    !path.startsWith("/") &&
    !path.includes("\\") &&
    path.length <= 500 &&
    !parts.some((part) => part === "." || part === "..") &&
    !parts.some((part) => IGNORED_DIRECTORIES.has(part.toLowerCase()))
  );
}

function sourceLanguage(path: string): string | undefined {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const extension = basename.includes(".")
    ? basename.slice(basename.lastIndexOf(".")).toLowerCase()
    : "";
  return LANGUAGE_EXTENSIONS[extension];
}

function maskStringsAndComments(source: string): string {
  const characters = source.split("");
  let quote: "'" | '"' | null = null;
  let tripleQuoted = false;
  let escaped = false;
  let inComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inComment) {
      if (character === "\n") {
        inComment = false;
      } else {
        characters[index] = " ";
      }
      continue;
    }

    if (quote) {
      if (character === "\n") {
        if (!tripleQuoted) quote = null;
        continue;
      }
      characters[index] = " ";
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === "\\") {
        escaped = true;
        continue;
      }
      if (tripleQuoted && source.startsWith(quote.repeat(3), index)) {
        characters[index + 1] = " ";
        characters[index + 2] = " ";
        index += 2;
        quote = null;
        tripleQuoted = false;
      } else if (!tripleQuoted && character === quote) {
        quote = null;
      }
      continue;
    }

    if (character === "#") {
      characters[index] = " ";
      inComment = true;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      tripleQuoted = source.startsWith(character.repeat(3), index);
      characters[index] = " ";
      if (tripleQuoted) {
        characters[index + 1] = " ";
        characters[index + 2] = " ";
        index += 2;
      }
    }
  }

  return characters.join("");
}

function stringLiteralValue(rhs: string): string | null {
  const value = rhs.trim();
  const quote = value[0];
  if (quote !== "'" && quote !== '"') return null;

  let escaped = false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === quote) {
      const remainder = value.slice(index + 1).trim();
      if (remainder && !remainder.startsWith("#")) return null;
      return value.slice(1, index);
    }
  }
  return null;
}

function analyzePythonSource(path: string, source: string): Finding[] {
  const lines = source.split(/\r?\n/);
  const maskedLines = maskStringsAndComments(source).split(/\r?\n/);
  const findings: Finding[] = [];
  const credentialName =
    /(?:^|[_-])(?:password|passwd|passphrase|secret|api[_-]?key|(?:(?:access|auth|refresh|client|bearer)[_-]?)?token)(?:$|[_-](?:value|secret|key)$)/i;
  const placeholderValue = /^(?:change[_ -]?me|your[_ -].*|example|dummy|placeholder|redacted|<.*>)$/i;

  lines.forEach((line, index) => {
    const maskedLine = maskedLines[index] ?? "";
    const assignment = maskedLine.match(
      /^\s*([A-Za-z_]\w*)\s*(?::\s*[^=]+)?\s*=\s*$/,
    );
    if (!assignment || !credentialName.test(assignment[1])) return;

    const literal = stringLiteralValue(line.slice(line.indexOf("=") + 1));
    if (!literal?.trim() || placeholderValue.test(literal.trim())) return;

    findings.push({
      file_path: path,
      title: "Possible hardcoded credential",
      description:
        "A string literal is assigned to a variable whose name suggests a password, token, or secret. This pattern may expose a credential if the file is committed.",
      severity: "High",
      line_number: index + 1,
      tool: "Browser pattern check",
      suggested_fix:
        "Load the value from an environment variable or secret manager, and rotate it if it was a real credential.",
      code_snippet: line.trim().slice(0, 500),
    });
  });

  const maskedSource = maskStringsAndComments(source);
  const seenEvalLines = new Set<number>();
  const evalPattern = /\beval\s*\(/g;
  let lineNumber = 1;
  let cursor = 0;
  for (const match of maskedSource.matchAll(evalPattern)) {
    const matchIndex = match.index ?? 0;
    while (cursor < matchIndex) {
      if (maskedSource[cursor] === "\n") lineNumber += 1;
      cursor += 1;
    }
    if (seenEvalLines.has(lineNumber)) continue;
    seenEvalLines.add(lineNumber);
    findings.push({
      file_path: path,
      title: "Possible use of eval()",
      description:
        "A call-shaped eval() expression was found in Python code. eval() can interpret attacker-controlled text as code.",
      severity: "High",
      line_number: lineNumber,
      tool: "Browser pattern check",
      suggested_fix:
        "Replace eval() with a safe parser or an explicit mapping of allowed operations.",
      code_snippet: (lines[lineNumber - 1] ?? "").trim().slice(0, 500),
    });
  }

  return findings;
}

function summarizeFindings(findings: Finding[]): AnalysisResult["summary"] {
  return {
    total: findings.length,
    critical: findings.filter((finding) => finding.severity === "Critical").length,
    high: findings.filter((finding) => finding.severity === "High").length,
    medium: findings.filter((finding) => finding.severity === "Medium").length,
    low: findings.filter((finding) => finding.severity === "Low").length,
    informational: findings.filter((finding) => finding.severity === "Informational").length,
  };
}

export async function analyzePublicRepository(value: string): Promise<AnalysisResult> {
  const identity = parseRepositoryUrl(value);
  const owner = encodeURIComponent(identity.owner);
  const repository = encodeURIComponent(identity.repository);
  const basePath = `/repos/${owner}/${repository}`;
  const warnings = [
    "GitHub Pages mode runs only two browser-side pattern checks: possible hardcoded credentials and eval() calls. It does not run Python AST, Ruff, Bandit, syntax checks, or AI explanations.",
    "Repository metadata and file listings use GitHub's anonymous API; bounded source files are fetched from GitHub's raw-content service. The API's shared anonymous limit still applies.",
  ];

  await checkGitHubApiQuota();
  const metadata = await githubGet<GitHubRepository>(basePath);
  if (!isRecord(metadata)) {
    throw new Error("GitHub returned invalid repository metadata.");
  }

  const name =
    typeof metadata.full_name === "string"
      ? metadata.full_name
      : `${identity.owner}/${identity.repository}`;
  const url = typeof metadata.html_url === "string" ? metadata.html_url : identity.url;
  const branch =
    typeof metadata.default_branch === "string" && metadata.default_branch
      ? metadata.default_branch
      : null;
  const languages = new Set<string>();
  if (typeof metadata.language === "string") {
    const primaryLanguage = GITHUB_LANGUAGE_NAMES[metadata.language.toLowerCase()];
    if (primaryLanguage) languages.add(primaryLanguage);
  }

  if (!branch) {
    warnings.push("This repository is empty or has no default branch to analyze.");
    return {
      status: "success",
      repository: {
        name,
        url,
        description: typeof metadata.description === "string" ? metadata.description : null,
        default_branch: null,
        stars: typeof metadata.stargazers_count === "number" ? metadata.stargazers_count : 0,
      },
      languages: [...languages].sort(),
      files_analyzed: [],
      total_files_analyzed: 0,
      findings: [],
      summary: summarizeFindings([]),
      warnings,
    };
  }

  const encodedBranch = encodeURIComponent(branch);
  const treePayload = await githubGet<GitHubTree>(
    `${basePath}/git/trees/${encodedBranch}?recursive=1`,
  );

  if (!isRecord(treePayload) || !Array.isArray(treePayload.tree)) {
    throw new Error("GitHub returned invalid repository tree data.");
  }
  if (treePayload.tree.length > MAX_TREE_ENTRIES) {
    throw new Error(
      `Repository contains more than ${MAX_TREE_ENTRIES} tree entries; the scan is capped for safety.`,
    );
  }
  if (treePayload.truncated === true) {
    warnings.push("GitHub truncated the repository tree; only returned files were considered.");
  }

  const pythonEntries: Array<{ path: string; size: number }> = [];
  for (const rawEntry of treePayload.tree) {
    if (!isRecord(rawEntry)) continue;
    const entry = rawEntry as GitHubTreeEntry;
    if (
      entry.type !== "blob" ||
      entry.mode === "120000" ||
      typeof entry.path !== "string" ||
      !isSafeSourcePath(entry.path)
    ) {
      continue;
    }

    const language = sourceLanguage(entry.path);
    if (language) languages.add(language);
    if (language !== "Python") continue;
    if (typeof entry.size !== "number" || entry.size < 0) {
      warnings.push(`Skipped ${entry.path}: GitHub did not provide valid file metadata.`);
      continue;
    }
    pythonEntries.push({ path: entry.path, size: entry.size });
  }

  if (pythonEntries.length > MAX_PYTHON_FILES) {
    warnings.push(`Only the first ${MAX_PYTHON_FILES} Python files were considered.`);
  }

  const selectedFiles: typeof pythonEntries = [];
  let selectedBytes = 0;
  for (const entry of pythonEntries) {
    if (selectedFiles.length >= MAX_PYTHON_FILES) break;
    if (entry.size > MAX_FILE_BYTES) {
      warnings.push(`Skipped ${entry.path}: file is larger than the 100 KB per-file limit.`);
      continue;
    }
    if (selectedBytes + entry.size > MAX_SOURCE_BYTES) {
      warnings.push("Stopped selecting files after reaching the 1 MB repository source limit.");
      break;
    }
    selectedFiles.push(entry);
    selectedBytes += entry.size;
  }

  const analyzedFiles: string[] = [];
  const findings: Finding[] = [];
  let downloadedBytes = 0;
  let sourceLimitReached = false;
  for (let offset = 0; offset < selectedFiles.length; offset += MAX_CONCURRENT_REQUESTS) {
    const batch = selectedFiles.slice(offset, offset + MAX_CONCURRENT_REQUESTS);
    const results = await Promise.all(
      batch.map(async (entry) => {
        const source = await githubRawGet(
          identity.owner,
          identity.repository,
          branch,
          entry.path,
        );
        return { entry, source };
      }),
    );

    for (const result of results) {
      const byteLength = new TextEncoder().encode(result.source).length;
      if (byteLength > MAX_FILE_BYTES) {
        warnings.push(`Skipped ${result.entry.path}: decoded file exceeds the 100 KB per-file limit.`);
        continue;
      }
      if (downloadedBytes + byteLength > MAX_SOURCE_BYTES) {
        warnings.push("Stopped reading files after reaching the 1 MB repository source limit.");
        sourceLimitReached = true;
        break;
      }

      downloadedBytes += byteLength;
      analyzedFiles.push(result.entry.path);
      findings.push(...analyzePythonSource(result.entry.path, result.source));
    }
    if (sourceLimitReached) break;
  }

  if (!languages.size) {
    warnings.push("No supported programming languages were detected.");
  } else if (!analyzedFiles.length) {
    warnings.push("No eligible Python files were analyzed; other detected languages are identified only.");
  }

  findings.sort(
    (left, right) =>
      left.file_path.localeCompare(right.file_path) ||
      (left.line_number ?? 0) - (right.line_number ?? 0) ||
      left.title.localeCompare(right.title),
  );

  return {
    status: "success",
    repository: {
      name,
      url,
      description: typeof metadata.description === "string" ? metadata.description : null,
      default_branch: branch,
      stars: typeof metadata.stargazers_count === "number" ? metadata.stargazers_count : 0,
    },
    languages: [...languages].sort(),
    files_analyzed: analyzedFiles,
    total_files_analyzed: analyzedFiles.length,
    findings,
    summary: summarizeFindings(findings),
    warnings,
  };
}

export function explainBrowserFinding(finding: Finding): Explanation {
  const isEvalFinding = finding.title.toLowerCase().includes("eval");
  return {
    provider: "static",
    available: false,
    explanation: finding.description,
    impact: isEvalFinding
      ? "If untrusted input reaches this call, it may be interpreted as executable Python. The browser check reports the code pattern; it does not establish whether the input is attacker-controlled."
      : "If the value is a real credential, committing it could expose access to the associated account or service. The browser check cannot determine whether the value is active.",
    suggested_fix: finding.suggested_fix,
    code_snippet: finding.code_snippet,
    unavailable_reason: "GitHub Pages has no AI backend configured.",
  };
}
