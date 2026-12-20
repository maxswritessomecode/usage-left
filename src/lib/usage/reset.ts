import type { ToolUsage } from "./types";

export function hasReset(tool: ToolUsage, now: number) {
  return tool.windows.some((window) =>
    window.resetsAt && Date.parse(window.resetsAt) <= now,
  );
}

// A reset is not proof that the new window still has its full allowance.
export function currentReading(tool: ToolUsage, now: number): ToolUsage {
  if (!hasReset(tool, now)) return tool;
  return {
    ...tool,
    status: "unavailable",
    summary: "Reset reached",
    windows: tool.windows.filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now),
    notes: "Waiting for a new reading. Refresh to check again.",
  };
}
