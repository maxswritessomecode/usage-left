import type { ToolUsage } from "./types";

export function hasReset(tool: ToolUsage, now: number) {
  return tool.windows.some((window) =>
    window.resetsAt && Date.parse(window.resetsAt) <= now,
  );
}

// A reset is not proof that the new window still has its full allowance.
export function currentReading(tool: ToolUsage, now: number): ToolUsage {
  if (tool.claudeHistoryAt) {
    const date = new Date(tool.claudeHistoryAt);
    const minutes = Math.max(0, Math.floor((now - date.getTime()) / 60_000));
    const age = minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
    const stamp = date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return {
      ...tool,
      summary: `Claude desktop · Recorded ${age}`,
      notes: `Last recorded ${stamp}. Open Usage in Claude to update these readings.`,
    };
  }
  if (!hasReset(tool, now)) return tool;
  return {
    ...tool,
    status: "unavailable",
    summary: "Reset reached",
    windows: tool.windows.filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now),
    notes: "Waiting for a new reading. Refresh to check again.",
  };
}
