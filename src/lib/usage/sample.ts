import type { ToolUsage, UsageSnapshot } from "./types";

function hoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

export function sampleSnapshot(): UsageSnapshot {
  const tools: ToolUsage[] = [
    {
      id: "claude",
      name: "Claude Code",
      kind: "metered",
      status: "ok",
      installed: true,
      summary: "58% left in the 5-hour window",
      windows: [
        { label: "5-hour", remainingPercent: 58, resetsAt: hoursFromNow(2.4) },
        { label: "Weekly", remainingPercent: 71, resetsAt: hoursFromNow(62) },
      ],
      source: "sample",
    },
    {
      id: "codex",
      name: "Codex",
      kind: "metered",
      status: "low",
      installed: true,
      summary: "18% left in the 5-hour window",
      windows: [
        { label: "5-hour", remainingPercent: 18, resetsAt: hoursFromNow(1.1) },
        { label: "Weekly", remainingPercent: 44, resetsAt: hoursFromNow(80) },
      ],
      notes: "ChatGPT and Codex share this allowance.",
      source: "sample",
    },
    {
      id: "grok-build",
      name: "Grok Build",
      kind: "metered",
      status: "ok",
      installed: true,
      summary: "91% left in the Monthly window",
      windows: [
        {
          label: "Monthly",
          remainingPercent: 91,
          resetsAt: hoursFromNow(150),
        },
      ],
      notes: "Shared with Cursor.",
      source: "sample",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      kind: "metered",
      status: "ok",
      installed: true,
      summary: "62% left in the Claude / GPT weekly window",
      windows: [
        {
          label: "Gemini 5-hour",
          remainingPercent: 91,
          resetsAt: hoursFromNow(3.2),
        },
        {
          label: "Gemini weekly",
          remainingPercent: 76,
          resetsAt: hoursFromNow(70),
        },
        { label: "Claude / GPT 5-hour", remainingPercent: 84, resetsAt: hoursFromNow(4) },
        { label: "Claude / GPT weekly", remainingPercent: 62, resetsAt: hoursFromNow(96) },
      ],
      source: "sample",
    },
    {
      id: "opencode",
      name: "OpenCode",
      kind: "metered",
      status: "ok",
      installed: true,
      summary: "72% left in the OpenRouter · Key 1 limit window",
      windows: [
        {
          label: "OpenRouter · Key 1 limit",
          remainingPercent: 72,
          resetsAt: null,
          detail: "$36.00 left of $50.00, resets monthly",
        },
        {
          label: "OpenRouter · Key 2 limit",
          remainingPercent: 90,
          resetsAt: null,
          detail: "$9.00 left of $10.00",
        },
        {
          label: "DeepSeek balance",
          remainingPercent: null,
          resetsAt: null,
          detail: "18.40 USD left",
        },
      ],
      notes:
        "OpenRouter keys may share an account balance.",
      source: "sample",
    },
    {
      id: "omlx",
      name: "oMLX",
      kind: "local",
      status: "offline",
      installed: true,
      summary: "Server is up, no model loaded right now",
      windows: [
        {
          label: "Model memory",
          remainingPercent: 100,
          resetsAt: null,
          detail: "32 GB free of 32 GB",
        },
      ],
      notes: "Local runtime. OpenCode can send work here.",
      source: "sample",
    },
    {
      id: "ollama",
      name: "Ollama",
      kind: "local",
      status: "offline",
      installed: true,
      summary: "Installed, no model loaded right now",
      windows: [],
      source: "sample",
    },
    {
      id: "lmstudio",
      name: "LM Studio",
      kind: "local",
      status: "ok",
      installed: true,
      summary: "Local runtime, 1 model loaded",
      windows: [],
      source: "sample",
    },
  ];

  return {
    collectedAt: new Date().toISOString(),
    mode: "sample",
    hostHint:
      "Sample data. Live remaining usage is read on the Mac where these tools are signed in.",
    tools,
  };
}
