export type Severity = "Critical" | "High" | "Medium" | "Low" | "Informational";

export interface Finding {
  file_path: string;
  title: string;
  description: string;
  severity: Severity;
  line_number: number | null;
  tool: string;
  suggested_fix: string | null;
  code_snippet: string | null;
}

export interface AnalysisResult {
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

export interface RecentAnalysis {
  name: string;
  url: string;
  total: number;
  createdAt: string;
}

export interface Explanation {
  provider: "openai" | "static";
  available: boolean;
  explanation: string;
  impact: string;
  suggested_fix: string | null;
  code_snippet: string | null;
  unavailable_reason?: string;
}
