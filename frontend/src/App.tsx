import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Code2,
  ExternalLink,
  FileCode2,
  Filter,
  FolderGit2,
  Gauge,
  Github,
  Info,
  LoaderCircle,
  LockKeyhole,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Terminal,
  TriangleAlert,
  X,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

type Severity = "Critical" | "High" | "Medium" | "Low" | "Informational";
type Page = "Overview" | "Findings" | "Repository";

interface Finding {
  file_path: string;
  title: string;
  description: string;
  severity: Severity;
  line_number: number | null;
  tool: string;
  suggested_fix: string | null;
  code_snippet: string | null;
}

interface AnalysisResult {
  status: string;
  repository: {
    name: string;
    url: string;
    description: string | null;
    default_branch: string | null;
    stars: number;
  };
  languages: string[];
  files_analyzed: string[];
  total_files_analyzed: number;
  findings: Finding[];
  summary: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    informational: number;
  };
  warnings: string[];
}

interface RecentAnalysis {
  name: string;
  url: string;
  total: number;
  createdAt: string;
}

interface Explanation {
  provider: "openai" | "static";
  available: boolean;
  explanation: string;
  impact: string;
  suggested_fix: string | null;
  code_snippet: string | null;
  unavailable_reason?: string;
}

const severityOrder: Severity[] = ["Critical", "High", "Medium", "Low", "Informational"];
const severityClasses: Record<Severity, string> = {
  Critical: "badge-critical",
  High: "badge-high",
  Medium: "badge-medium",
  Low: "badge-low",
  Informational: "badge-info",
};

function readRecentAnalyses(): RecentAnalysis[] {
  try {
    const stored = localStorage.getItem("ai-reviewer-recent");
    return stored ? (JSON.parse(stored) as RecentAnalysis[]) : [];
  } catch {
    return [];
  }
}

function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [recentAnalyses, setRecentAnalyses] = useState(readRecentAnalyses);
  const [searchText, setSearchText] = useState("");
  const [severityFilter, setSeverityFilter] = useState("All severities");
  const [toolFilter, setToolFilter] = useState("All analyzers");
  const [expandedFinding, setExpandedFinding] = useState<string | null>(null);
  const [explanations, setExplanations] = useState<Record<string, Explanation>>({});
  const [explainingFinding, setExplainingFinding] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("ai-reviewer-recent", JSON.stringify(recentAnalyses));
  }, [recentAnalyses]);

  const filteredFindings = useMemo(() => {
    if (!analysis) return [];
    const query = searchText.trim().toLowerCase();
    return analysis.findings.filter((finding) => {
      const matchesSearch =
        !query ||
        [finding.title, finding.description, finding.file_path, finding.tool]
          .join(" ")
          .toLowerCase()
          .includes(query);
      const matchesSeverity =
        severityFilter === "All severities" || finding.severity === severityFilter;
      const matchesTool = toolFilter === "All analyzers" || finding.tool.includes(toolFilter);
      return matchesSearch && matchesSeverity && matchesTool;
    });
  }, [analysis, searchText, severityFilter, toolFilter]);

  async function analyzeRepository(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage("Overview");
    setError("");
    setAnalysis(null);
    setExplanations({});
    setIsAnalyzing(true);

    try {
      const response = await fetch(`${API_URL}/analyze/repository`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repository_url: repositoryUrl.trim() }),
      });
      const payload = (await response.json()) as AnalysisResult & { detail?: string };
      if (!response.ok) throw new Error(payload.detail ?? "Repository analysis failed.");

      setAnalysis(payload);
      setRecentAnalyses((current) =>
        [
          {
            name: payload.repository.name,
            url: payload.repository.url,
            total: payload.summary.total,
            createdAt: new Date().toISOString(),
          },
          ...current.filter((item) => item.url !== payload.repository.url),
        ].slice(0, 5),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not reach the reviewer API. Confirm the backend is running.",
      );
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function explainFinding(finding: Finding, key: string) {
    if (explanations[key]) {
      setExpandedFinding((current) => (current === key ? null : key));
      return;
    }
    setExplainingFinding(key);
    setExpandedFinding(key);
    try {
      const response = await fetch(`${API_URL}/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ finding }),
      });
      const explanation = (await response.json()) as Explanation & { detail?: string };
      if (!response.ok) throw new Error(explanation.detail ?? "Explanation request failed.");
      setExplanations((current) => ({ ...current, [key]: explanation }));
    } catch (caught) {
      setExplanations((current) => ({
        ...current,
        [key]: {
          provider: "static",
          available: false,
          explanation:
            caught instanceof Error
              ? caught.message
              : "Could not load an explanation. The original static finding is still available.",
          impact: finding.description,
          suggested_fix: finding.suggested_fix,
          code_snippet: null,
        },
      }));
    } finally {
      setExplainingFinding(null);
    }
  }

  const navigation: { name: Page; icon: typeof Gauge }[] = [
    { name: "Overview", icon: Gauge },
    { name: "Findings", icon: Shield },
    { name: "Repository", icon: FolderGit2 },
  ];

  return (
    <div className="app-shell min-h-screen bg-slate-50 text-slate-900">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><Code2 size={20} strokeWidth={2.5} /></div>
          <span>review<span className="brand-accent">/</span>ai</span>
        </div>

        <div className="workspace-label">WORKSPACE</div>
        <div className="workspace-switcher">
          <div className="workspace-avatar">A</div>
          <div className="workspace-copy">
            <strong>Personal workspace</strong>
            <span>Free plan</span>
          </div>
          <ChevronDown size={15} className="muted-icon" />
        </div>

        <div className="nav-label">ANALYSIS</div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navigation.map(({ name, icon: Icon }) => (
            <button
              className={`nav-item ${page === name ? "nav-item-active" : ""}`}
              key={name}
              onClick={() => setPage(name)}
              type="button"
            >
              <Icon size={17} />
              <span>{name}</span>
              {name === "Findings" && analysis && (
                <span className="nav-count">{analysis.summary.total}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="nav-label recent-label">RECENT REPOSITORIES</div>
        <div className="recent-list">
          {recentAnalyses.length ? (
            recentAnalyses.slice(0, 4).map((recent) => (
              <button
                className="recent-link"
                key={recent.url}
                onClick={() => {
                  setRepositoryUrl(recent.url);
                  setPage("Repository");
                }}
                title={recent.url}
                type="button"
              >
                <Github size={15} />
                <span>{recent.name.split("/").pop()}</span>
              </button>
            ))
          ) : (
            <p className="recent-empty">Your scans will appear here.</p>
          )}
        </div>

        <div className="sidebar-bottom">
          <div className="sidebar-tip">
            <div className="tip-icon"><Sparkles size={16} /></div>
            <strong>Thoughtful reviews, faster.</strong>
            <p>Static analysis first. AI explanations when you need them.</p>
          </div>
          <div className="sidebar-profile">
            <div className="profile-avatar">D</div>
            <div className="workspace-copy">
              <strong>Developer</strong>
              <span>Local session</span>
            </div>
            <ChevronDown size={15} className="muted-icon" />
          </div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span><span className="crumb-slash">/</span><strong>{page}</strong>
          </div>
          <div className="topbar-actions">
            <a className="docs-link" href={`${API_URL}/docs`} target="_blank" rel="noreferrer">
              <BookOpen size={15} /> API docs <ExternalLink size={12} />
            </a>
            <span className="topbar-divider" />
            <div className="top-avatar">D</div>
          </div>
        </header>

        <div className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-dot" /> CODE INTELLIGENCE</div>
              <h1>{page === "Findings" ? "Review findings" : page === "Repository" ? "Analyze a repository" : "Code review, at a glance."}</h1>
              <p className="page-subtitle">
                {page === "Findings"
                  ? "Explore issues detected by static analysis, with actionable context."
                  : "Understand code quality and security risks before they reach production."}
              </p>
            </div>
            {analysis && (
              <button
                className="secondary-button new-scan-button"
                onClick={() => {
                  setPage("Repository");
                  document.getElementById("repository-url")?.focus();
                }}
                type="button"
              >
                <Code2 size={15} /> New analysis
              </button>
            )}
          </div>

          <section className="scan-panel">
            <div className="scan-panel-copy">
              <div className="scan-icon"><Github size={19} /></div>
              <div>
                <h2>Start with a GitHub repository</h2>
                <p>Public repositories only · Python files analyzed with AST, Ruff &amp; Bandit</p>
              </div>
            </div>
            <form className="scan-form" onSubmit={analyzeRepository}>
              <label className="sr-only" htmlFor="repository-url">GitHub repository URL</label>
              <div className="url-input-wrap">
                <Github size={17} />
                <input
                  autoComplete="url"
                  id="repository-url"
                  onChange={(event) => setRepositoryUrl(event.target.value)}
                  placeholder="https://github.com/owner/repository"
                  required
                  type="url"
                  value={repositoryUrl}
                />
                {repositoryUrl && (
                  <button
                    aria-label="Clear repository URL"
                    className="clear-input"
                    onClick={() => setRepositoryUrl("")}
                    type="button"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              <button className="primary-button" disabled={isAnalyzing} type="submit">
                {isAnalyzing ? (
                  <><LoaderCircle className="spin" size={16} /> Analyzing</>
                ) : (
                  <>Analyze repository <ArrowRight size={16} /></>
                )}
              </button>
            </form>
            {error && (
              <div className="error-banner" role="alert">
                <CircleAlert size={16} /> <span>{error}</span>
              </div>
            )}
          </section>

          {isAnalyzing && (
            <div className="loading-panel" role="status">
              <div className="loading-orbit"><LoaderCircle className="spin" size={24} /></div>
              <div>
                <strong>Reviewing source files</strong>
                <p>Fetching repository metadata and running static analysis. This can take a moment.</p>
              </div>
            </div>
          )}

          {analysis && !isAnalyzing && (
            <>
              <div className="repo-summary">
                <div className="repo-identity">
                  <div className="repo-avatar"><Github size={21} /></div>
                  <div className="repo-name-block">
                    <a href={analysis.repository.url} target="_blank" rel="noreferrer">
                      {analysis.repository.name}<ExternalLink size={13} />
                    </a>
                    <span>{analysis.repository.description || "Repository analysis complete"}</span>
                  </div>
                </div>
                <div className="repo-meta">
                  <span><GitBranchIcon /> {analysis.repository.default_branch || "No default branch"}</span>
                  <span><FileCode2 size={15} /> {analysis.total_files_analyzed} Python {analysis.total_files_analyzed === 1 ? "file" : "files"}</span>
                  <span><ShieldCheck size={15} /> {analysis.summary.total} findings</span>
                </div>
                <div className="language-row">
                  <span className="mini-label">LANGUAGES</span>
                  {analysis.languages.length ? analysis.languages.map((language) => (
                    <span className="language-chip" key={language}>{language}</span>
                  )) : <span className="subtle-text">No supported source files detected</span>}
                </div>
              </div>

              {analysis.warnings.map((warning) => (
                <div className="warning-banner" key={warning}><Info size={15} /> {warning}</div>
              ))}

              <section className="overview-grid">
                <div className="summary-card">
                  <div className="section-title-row">
                    <div><span className="section-kicker">ANALYSIS SUMMARY</span><h2>Issue overview</h2></div>
                    <span className="summary-scope">This scan</span>
                  </div>
                  <div className="total-issues">
                    <strong>{analysis.summary.total}</strong>
                    <span>{analysis.summary.total === 1 ? "issue detected" : "issues detected"}</span>
                    <span className="total-icon"><Shield size={19} /></span>
                  </div>
                  <div className="severity-breakdown">
                    {severityOrder.slice(0, 4).map((severity) => {
                      const count = analysis.summary[severity.toLowerCase() as "critical" | "high" | "medium" | "low"];
                      const width = analysis.summary.total ? (count / analysis.summary.total) * 100 : 0;
                      return (
                        <div className="severity-row" key={severity}>
                          <span className={`severity-dot dot-${severity.toLowerCase()}`} />
                          <span className="severity-name">{severity}</span>
                          <div className="severity-track"><span className={`severity-fill fill-${severity.toLowerCase()}`} style={{ width: `${width}%` }} /></div>
                          <strong>{count}</strong>
                        </div>
                      );
                    })}
                  </div>
                  <div className={`quality-note ${analysis.summary.critical + analysis.summary.high === 0 ? "quality-good" : "quality-review"}`}>
                    {analysis.summary.critical + analysis.summary.high === 0
                      ? <><ShieldCheck size={16} /><span><strong>Looking good.</strong> No critical or high-severity issues were found.</span></>
                      : <><TriangleAlert size={16} /><span><strong>Needs attention.</strong> Review the high-priority findings before shipping.</span></>}
                  </div>
                </div>

                <div className="metrics-column">
                  <MetricCard
                    icon={LockKeyhole}
                    label="Critical issues"
                    value={analysis.summary.critical}
                    tone="critical"
                    note={analysis.summary.critical ? "Requires immediate review" : "No critical findings"}
                  />
                  <MetricCard
                    icon={TriangleAlert}
                    label="High severity"
                    value={analysis.summary.high}
                    tone="high"
                    note={analysis.summary.high ? "Prioritize these findings" : "No high-severity findings"}
                  />
                  <MetricCard
                    icon={Terminal}
                    label="Files analyzed"
                    value={analysis.total_files_analyzed}
                    tone="neutral"
                    note={`${analysis.languages.length} language${analysis.languages.length === 1 ? "" : "s"} detected`}
                  />
                </div>
              </section>

              <section className="findings-section">
                <div className="findings-heading">
                  <div>
                    <span className="section-kicker">DETERMINISTIC ANALYSIS</span>
                    <h2>Findings <span className="heading-count">{filteredFindings.length}</span></h2>
                  </div>
                  <button className="text-button" onClick={() => setPage("Findings")} type="button">
                    View all findings <ArrowRight size={15} />
                  </button>
                </div>
                <FindingsList
                  analysis={analysis}
                  explanations={explanations}
                  explainingFinding={explainingFinding}
                  expandedFinding={expandedFinding}
                  filteredFindings={page === "Findings" ? filteredFindings : filteredFindings.slice(0, 4)}
                  onExplain={explainFinding}
                  onSeverityChange={setSeverityFilter}
                  onSearchChange={setSearchText}
                  onToolChange={setToolFilter}
                  searchText={searchText}
                  severityFilter={severityFilter}
                  toolFilter={toolFilter}
                  showFilters={page === "Findings"}
                  toggleExpanded={setExpandedFinding}
                />
              </section>
            </>
          )}

          {!analysis && !isAnalyzing && !error && (
            <div className="welcome-grid">
              <section className="welcome-card">
                <div className="welcome-topline">
                  <div className="welcome-icon"><ShieldCheck size={20} /></div>
                  <span className="live-tag"><span /> READY TO REVIEW</span>
                </div>
                <h2>Know what your code is telling you.</h2>
                <p>Run a focused review against real source code. Every finding is backed by a static analyzer—AI is used only to explain results.</p>
                <div className="tool-pills">
                  <span><Code2 size={14} /> Python AST</span>
                  <span><Terminal size={14} /> Ruff</span>
                  <span><Shield size={14} /> Bandit</span>
                </div>
              </section>
              <section className="recent-card">
                <div className="section-title-row">
                  <div><span className="section-kicker">YOUR WORKSPACE</span><h2>Recent analyses</h2></div>
                  <Clock3 size={17} className="muted-icon" />
                </div>
                {recentAnalyses.length ? (
                  <div className="recent-analysis-list">
                    {recentAnalyses.map((recent) => (
                      <button
                        className="recent-analysis-row"
                        key={recent.url}
                        onClick={() => {
                          setRepositoryUrl(recent.url);
                          setPage("Repository");
                        }}
                        type="button"
                      >
                        <div className="recent-repo-icon"><Github size={17} /></div>
                        <div className="recent-analysis-copy">
                          <strong>{recent.name}</strong>
                          <span>{new Date(recent.createdAt).toLocaleDateString()} · {recent.total} findings</span>
                        </div>
                        <ArrowRight size={15} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="recent-empty-state">
                    <div className="empty-clock"><Clock3 size={19} /></div>
                    <strong>No reviews yet</strong>
                    <p>Your recent repository analyses will show up here.</p>
                  </div>
                )}
              </section>
            </div>
          )}

          <footer className="page-footer">
            <span><span className="footer-status" /> All analysis runs locally, no code is executed.</span>
            <span>Built for careful code review <span className="footer-heart">♥</span></span>
          </footer>
        </div>
      </main>
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  tone,
  note,
}: {
  icon: typeof Shield;
  label: string;
  value: number;
  tone: "critical" | "high" | "neutral";
  note: string;
}) {
  return (
    <div className={`metric-card metric-${tone}`}>
      <div className={`metric-icon metric-icon-${tone}`}><Icon size={17} /></div>
      <div className="metric-copy">
        <span>{label}</span>
        <div><strong>{value}</strong><small>{note}</small></div>
      </div>
      <span className="metric-trend">{value > 0 ? <ArrowUpRight size={15} /> : <ArrowDownRight size={15} />}</span>
    </div>
  );
}

function FindingsList({
  analysis,
  filteredFindings,
  explanations,
  explainingFinding,
  expandedFinding,
  onExplain,
  onSeverityChange,
  onSearchChange,
  onToolChange,
  searchText,
  severityFilter,
  toolFilter,
  showFilters,
  toggleExpanded,
}: {
  analysis: AnalysisResult;
  filteredFindings: Finding[];
  explanations: Record<string, Explanation>;
  explainingFinding: string | null;
  expandedFinding: string | null;
  onExplain: (finding: Finding, key: string) => void;
  onSeverityChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onToolChange: (value: string) => void;
  searchText: string;
  severityFilter: string;
  toolFilter: string;
  showFilters: boolean;
  toggleExpanded: (value: string | null | ((current: string | null) => string | null)) => void;
}) {
  const analyzers = [...new Set(analysis.findings.flatMap((finding) => finding.tool.split(" + ")))];
  return (
    <div className="findings-card">
      {showFilters && (
        <div className="filter-toolbar">
          <label className="findings-search">
            <Search size={16} />
            <input
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search findings, files, tools..."
              value={searchText}
            />
            {searchText && <button aria-label="Clear search" onClick={() => onSearchChange("")} type="button"><X size={14} /></button>}
          </label>
          <label className="select-wrap">
            <Filter size={14} />
            <select onChange={(event) => onSeverityChange(event.target.value)} value={severityFilter}>
              <option>All severities</option>
              {severityOrder.map((severity) => <option key={severity}>{severity}</option>)}
            </select>
            <ChevronDown size={14} />
          </label>
          <label className="select-wrap">
            <select onChange={(event) => onToolChange(event.target.value)} value={toolFilter}>
              <option>All analyzers</option>
              {analyzers.map((analyzer) => <option key={analyzer}>{analyzer}</option>)}
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
      )}
      {!filteredFindings.length ? (
        <div className="findings-empty">
          {analysis.findings.length
            ? <><Search size={19} /><strong>No findings match these filters</strong><span>Try changing the search or filters.</span></>
            : <><ShieldCheck size={22} /><strong>No issues detected</strong><span>Static analysis did not find any issues in the supported source files.</span></>}
        </div>
      ) : (
        <div className="finding-list">
          {filteredFindings.map((finding) => {
            const key = `${finding.file_path}:${finding.line_number ?? 0}:${finding.title}`;
            const explanation = explanations[key];
            const isExpanded = expandedFinding === key;
            return (
              <article className="finding-item" key={key}>
                <div className="finding-main">
                  <div className="finding-status-mark"><span className={`severity-dot dot-${finding.severity.toLowerCase()}`} /></div>
                  <div className="finding-content">
                    <div className="finding-title-row">
                      <h3>{finding.title}</h3>
                      <span className={`severity-badge ${severityClasses[finding.severity]}`}>{finding.severity}</span>
                    </div>
                    <p className="finding-description">{finding.description}</p>
                    <div className="finding-meta">
                      <span><FileCode2 size={13} /> {finding.file_path}</span>
                      {finding.line_number && <span className="line-indicator">Line {finding.line_number}</span>}
                      <span className="analyzer-indicator">{finding.tool}</span>
                    </div>
                    {finding.code_snippet && (
                      <pre className="code-snippet"><code>{finding.code_snippet}</code></pre>
                    )}
                    {finding.suggested_fix && (
                      <div className="suggestion"><Check size={14} /><span><strong>Suggested fix</strong> {finding.suggested_fix}</span></div>
                    )}
                    {isExpanded && (
                      <div className="ai-explanation">
                        {explainingFinding === key ? (
                          <div className="explanation-loading"><LoaderCircle className="spin" size={15} /> Preparing explanation...</div>
                        ) : explanation ? (
                          <>
                            <div className="explanation-header">
                              <Sparkles size={15} />
                              <strong>{explanation.available ? "AI explanation" : "Static explanation"}</strong>
                              {!explanation.available && <span>AI unavailable</span>}
                            </div>
                            {!explanation.available && (
                              <p className="ai-unavailable">AI explanations are unavailable without a configured API key. Showing the analyzer-backed explanation instead.</p>
                            )}
                            <p>{explanation.explanation}</p>
                            <p><strong>Potential impact:</strong> {explanation.impact}</p>
                            {explanation.suggested_fix && <p><strong>Practical fix:</strong> {explanation.suggested_fix}</p>}
                            {explanation.code_snippet && (
                              <pre className="code-snippet"><code>{explanation.code_snippet}</code></pre>
                            )}
                          </>
                        ) : null}
                      </div>
                    )}
                    <button className="explain-button" onClick={() => onExplain(finding, key)} type="button">
                      <Sparkles size={14} />
                      {isExpanded && explanation ? "Hide explanation" : "Explain this finding"}
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function GitBranchIcon() {
  return <Code2 size={15} />;
}

export default App;
