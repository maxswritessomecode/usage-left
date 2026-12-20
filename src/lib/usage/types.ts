export type ToolKind = "metered" | "local" | "unknown";

export type ToolStatus =
  | "ok"
  | "low"
  | "exhausted"
  | "offline"
  | "unavailable"
  | "error";

export type UsageWindow = {
  label: string;
  remainingPercent: number | null;
  resetsAt: string | null;
  detail?: string;
};

export type ToolUsage = {
  id: string;
  name: string;
  kind: ToolKind;
  status: ToolStatus;
  installed: boolean;
  summary: string;
  windows: UsageWindow[];
  notes?: string;
  claudeHistoryAt?: string;
  source: "live" | "sample";
};

export type UsageSnapshot = {
  collectedAt: string;
  mode: "live" | "sample";
  hostHint: string;
  tools: ToolUsage[];
};
