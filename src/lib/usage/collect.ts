import { execFile } from "node:child_process";
import { access, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { currentReading, hasReset } from "./reset";
import { sampleSnapshot } from "./sample";
import type { ToolStatus, ToolUsage, UsageSnapshot, UsageWindow } from "./types";

const execFileAsync = promisify(execFile);
const CACHE_MS = 60_000;

let cache: { at: number; snapshot: UsageSnapshot } | null = null;
let inflight: Promise<UsageSnapshot> | null = null;

export async function collectUsage(force = false): Promise<UsageSnapshot> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS &&
      !cache.snapshot.tools.some((tool) => hasReset(tool, Date.now()))) {
    return cache.snapshot;
  }
  if (inflight) return inflight;
  inflight = collectUsageFresh().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function collectUsageFresh(): Promise<UsageSnapshot> {

  const tools = (
    await Promise.all([
      collectClaude(),
      collectCodex(),
      collectGrokBuild(),
      collectAntigravity(),
      collectOpenCode(),
      collectOmlx(),
      collectOllama(),
      collectLmStudio(),
    ])
  ).filter((tool): tool is ToolUsage => tool !== null);

  const usable = tools.filter(
    (tool) =>
      tool.windows.length > 0 ||
      tool.status === "ok" ||
      tool.status === "low" ||
      tool.status === "exhausted" ||
      tool.status === "offline",
  );
  const snapshot: UsageSnapshot =
    usable.length === 0
      ? sampleSnapshot()
      : {
          collectedAt: new Date().toISOString(),
          mode: "live",
          hostHint: "Live readings from the tools signed in on this machine.",
          tools: tools.map((tool) => currentReading(tool, Date.now())).sort(compareTools),
        };

  cache = { at: Date.now(), snapshot };
  return snapshot;
}

function compareTools(a: ToolUsage, b: ToolUsage): number {
  const rank = (tool: ToolUsage) => {
    if (tool.status === "exhausted") return 0;
    if (tool.status === "low") return 1;
    if (tool.kind === "metered") return 2;
    if (tool.kind === "local") return 3;
    return 4;
  };
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}

function home(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

function toolPath(): string {
  const homeDir = os.homedir();
  return [
    path.join(homeDir, ".local/bin"),
    path.join(homeDir, ".opencode/bin"),
    path.join(homeDir, ".omlx/bin"),
    path.join(homeDir, ".lmstudio/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    process.env.PATH ?? "",
  ].join(path.delimiter);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function runCli(
  command: string,
  args: string[],
  timeoutMs = 8000,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: timeoutMs,
      env: { ...process.env, PATH: toolPath() },
      maxBuffer: 2_000_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function which(command: string): Promise<string | null> {
  const stdout = await runCli("which", [command], 2000);
  const resolved = stdout?.trim();
  return resolved ? resolved : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function remainingFromUsed(used: number | null): number | null {
  return used === null ? null : clampPercent(100 - used);
}

function remainingFromFraction(fraction: number | null): number | null {
  return fraction === null ? null : clampPercent(fraction * 100);
}

function isoFromUnknown(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  const numeric = asNumber(value);
  if (numeric === null) return null;
  const ms = numeric < 1e12 ? numeric * 1000 : numeric;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function statusFromWindows(
  windows: UsageWindow[],
  fallback: ToolStatus = "ok",
): ToolStatus {
  const percents = windows
    .map((window) => window.remainingPercent)
    .filter((value): value is number => value !== null);
  if (percents.length === 0) return fallback;
  const lowest = Math.min(...percents);
  if (lowest <= 0) return "exhausted";
  if (lowest < 30) return "low";
  return "ok";
}

function summaryFromWindows(windows: UsageWindow[], fallback: string): string {
  const ranked = windows
    .filter((window) => window.remainingPercent !== null)
    .sort(
      (a, b) => (a.remainingPercent ?? 101) - (b.remainingPercent ?? 101),
    );
  const tightest = ranked[0];
  if (!tightest || tightest.remainingPercent === null) return fallback;
  return `${tightest.remainingPercent}% left in the ${tightest.label} window`;
}

function unavailable(
  id: string,
  name: string,
  kind: ToolUsage["kind"],
  summary: string,
  notes?: string,
): ToolUsage {
  return {
    id,
    name,
    kind,
    status: "unavailable",
    installed: true,
    summary,
    windows: [],
    notes,
    source: "live",
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
): Promise<unknown | null> {
  try {
    const response = await fetch(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function nested(value: unknown, keys: string[]): unknown {
  let current: unknown = value;
  for (const key of keys) {
    const record = asRecord(current);
    if (!record) return undefined;
    current = record[key];
  }
  return current;
}

function stringField(value: unknown, keys: string[]): string | null {
  const found = nested(value, keys);
  return typeof found === "string" && found.trim() ? found : null;
}

async function collectClaude(): Promise<ToolUsage | null> {
  const installed =
    (await exists(home(".claude"))) || (await which("claude")) !== null;
  if (!installed) return null;

  const token = await readClaudeToken();
  if (!token) {
    const history = await claudeHistoryFallback();
    if (history) return history;
    return unavailable(
      "claude",
      "Claude Code",
      "metered",
      "Signed-in Claude usage is not available",
      "Open Claude Code and sign in, then refresh.",
    );
  }

  const payload = await fetchJson("https://api.anthropic.com/api/oauth/usage", {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
      "anthropic-version": "2023-06-01",
      Accept: "application/json",
    },
  });
  if (!payload) {
    const history = await claudeHistoryFallback();
    if (history) return history;
    return {
      ...unavailable(
        "claude",
        "Claude Code",
        "metered",
        "Could not read Claude remaining usage",
      ),
      status: "error",
    };
  }

  const windows: UsageWindow[] = [];
  const fiveHour = asRecord(nested(payload, ["five_hour"]));
  const weekly = asRecord(nested(payload, ["seven_day"]));
  if (fiveHour) {
    windows.push({
      label: "5-hour",
      remainingPercent: remainingFromUsed(asNumber(fiveHour.utilization)),
      resetsAt: isoFromUnknown(fiveHour.resets_at),
    });
  }
  if (weekly) {
    windows.push({
      label: "Weekly",
      remainingPercent: remainingFromUsed(asNumber(weekly.utilization)),
      resetsAt: isoFromUnknown(weekly.resets_at),
    });
  }

  const record = asRecord(payload);
  if (record) {
    for (const [key, value] of Object.entries(record)) {
      if (!key.startsWith("seven_day_") || key === "seven_day") continue;
      const window = asRecord(value);
      if (!window) continue;
      windows.push({
        label: quotaLabel(key.slice(10), "Weekly quota", "Weekly "),
        remainingPercent: remainingFromUsed(asNumber(window.utilization)),
        resetsAt: isoFromUnknown(window.resets_at),
      });
    }
  }

  return {
    id: "claude",
    name: "Claude Code",
    kind: "metered",
    status: statusFromWindows(windows, "unavailable"),
    installed: true,
    summary: summaryFromWindows(windows, "Claude usage returned no windows"),
    windows,
    source: "live",
  };
}

async function collectCodex(): Promise<ToolUsage | null> {
  const installed =
    (await exists(home(".codex"))) || (await which("codex")) !== null;
  if (!installed) return null;

  const auth = await readJson(home(".codex", "auth.json"));
  const token =
    stringField(auth, ["tokens", "access_token"]) ??
    stringField(auth, ["access_token"]);
  const accountId =
    stringField(auth, ["tokens", "account_id"]) ??
    stringField(auth, ["account_id"]);
  if (!token) {
    const local = await codexSessionFallback();
    if (local) return local;
    return unavailable(
      "codex",
      "Codex",
      "metered",
      "Signed-in Codex usage is not available",
      "Sign in with Codex, then refresh.",
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };
  if (accountId) headers["ChatGPT-Account-Id"] = accountId;

  const payload = await fetchJson("https://chatgpt.com/backend-api/wham/usage", {
    headers,
  });
  if (!payload) {
    const local = await codexSessionFallback();
    if (local) return local;
    return {
      ...unavailable(
        "codex",
        "Codex",
        "metered",
        "Could not read Codex remaining usage",
      ),
      status: "error",
    };
  }

  const windows: UsageWindow[] = [];
  for (const [label, key] of [
    ["Primary", "primary_window"],
    ["Secondary", "secondary_window"],
  ] as const) {
    const window = asRecord(nested(payload, ["rate_limit", key]));
    if (!window) continue;
    const seconds = asNumber(window.limit_window_seconds);
    const windowLabel =
      seconds === 18000 ? "5-hour" : seconds === 604800 ? "Weekly" : label;
    windows.push({
      label: windowLabel,
      remainingPercent: remainingFromUsed(asNumber(window.used_percent)),
      resetsAt: isoFromUnknown(window.reset_at),
    });
  }

  return {
    id: "codex",
    name: "Codex",
    kind: "metered",
    status: statusFromWindows(windows, "unavailable"),
    installed: true,
    summary: summaryFromWindows(windows, "Codex usage returned no windows"),
    windows,
    notes: "Shared with ChatGPT.",
    source: "live",
  };
}

async function collectGrokBuild(): Promise<ToolUsage | null> {
  const installed =
    (await which("grok")) !== null ||
    (await which("cursor-agent")) !== null ||
    (await exists(home(".grok"))) ||
    (await exists(
      home(
        "Library",
        "Application Support",
        "Cursor",
        "User",
        "globalStorage",
        "state.vscdb",
      ),
    ));
  if (!installed) return null;

  const cli = await readGrokBuildCliUsage();
  if (cli) return cli;

  return unavailable(
    "grok-build",
    "Grok Build",
    "metered",
    "Grok Build usage is not readable yet",
    "Run grok usage on this machine, then refresh.",
  );
}

async function readGrokBuildCliUsage(): Promise<ToolUsage | null> {
  const stdout =
    (await runCli("grok", ["usage", "--json"], 10000)) ??
    (await runCli("cursor-agent", ["usage", "--json"], 10000)) ??
    (await runCli("grok", ["usage"], 10000));
  if (!stdout) return null;

  try {
    const payload = JSON.parse(stdout);
    const record = asRecord(payload);
    const used = asNumber(record?.usedPercent);
    const period = quotaLabel(record?.period, "Plan");
    const windows: UsageWindow[] =
      used === null
        ? windowsFromLoosePayload(payload)
        : [
            {
              label: period.charAt(0).toUpperCase() + period.slice(1),
              remainingPercent: remainingFromUsed(used),
              resetsAt: isoFromUnknown(record?.resetsAt),
            },
          ];
    if (windows.length === 0) return null;
    return {
      id: "grok-build",
      name: "Grok Build",
      kind: "metered",
      status: statusFromWindows(windows, "ok"),
      installed: true,
      summary: summaryFromWindows(windows, "Grok Build usage reported"),
      windows,
      notes: "Shared with Cursor.",
      source: "live",
    };
  } catch {
    return null;
  }
}

function antigravityWindows(payload: unknown): UsageWindow[] {
  const groups = nested(payload, ["command", "data", "groups"]);
  if (!Array.isArray(groups)) return [];
  const windows: UsageWindow[] = [];
  for (const [index, entry] of groups.entries()) {
    const group = asRecord(entry);
    if (!Array.isArray(group?.buckets)) continue;
    const name = String(group.name).toLowerCase();
    const label = name.includes("gemini") ? "Gemini"
      : name.includes("claude") && name.includes("gpt") ? "Claude / GPT"
      : quotaLabel(group.name, `Group ${index + 1}`);
    for (const item of group.buckets) {
      const bucket = asRecord(item);
      const remainingPercent = remainingFromFraction(asNumber(bucket?.remaining_fraction));
      if (remainingPercent === null) continue;
      const period = bucket?.window === "5h" ? "5-hour" : quotaLabel(bucket?.window, "Quota").toLowerCase();
      windows.push({ label: `${label} ${period}`, remainingPercent, resetsAt: isoFromUnknown(bucket?.reset_time) });
    }
  }
  return windows;
}

async function collectAntigravity(): Promise<ToolUsage | null> {
  const installed =
    (await which("agy")) !== null ||
    (await exists(home(".gemini", "antigravity-cli"))) ||
    (await exists(home(".antigravity-ide")));
  if (!installed) return null;

  const stdout =
    (await runCli("agy", ["usage", "--json"], 12000)) ??
    (await runCli("agy", ["usage"], 12000));
  if (!stdout) {
    return unavailable(
      "antigravity",
      "Antigravity",
      "metered",
      "Antigravity usage command did not return quota",
      "Run agy usage on this machine, then refresh.",
    );
  }

  let windows: UsageWindow[];
  try {
    const payload = JSON.parse(stdout);
    const record = asRecord(payload);
    windows = antigravityWindows(payload);
    if (!windows.length) windows = windowsFromLoosePayload(record?.usage ?? payload);
    if (!windows.length && typeof record?.response === "string") {
      windows = windowsFromUsageText(record.response);
    }
  } catch {
    windows = windowsFromUsageText(stdout);
  }
  return {
    id: "antigravity",
    name: "Antigravity",
    kind: "metered",
    status: statusFromWindows(windows, "unavailable"),
    installed: true,
    summary: summaryFromWindows(windows, "No Antigravity quota available"),
    windows,
    source: "live",
  };
}

const LOCAL_OPENCODE_PROVIDERS = new Set(["omlx", "lmstudio", "ollama"]);
const METERED_OPENCODE_PROVIDERS = ["openrouter", "deepseek"] as const;

async function collectOpenCode(): Promise<ToolUsage | null> {
  const installed =
    (await which("opencode")) !== null ||
    (await exists(home(".opencode"))) ||
    (await exists(home(".config", "opencode"))) ||
    (await exists(home(".local", "share", "opencode")));
  if (!installed) return null;

  const config = await readOpenCodeConfig();
  const connected = await listOpenCodeIntegrations();
  const windows: UsageWindow[] = [];
  const notes: string[] = [];
  let sawMetered = false;
  let readError = false;

  const goWindows = await readOpenCodeGoWindows();
  if (goWindows.length > 0) {
    sawMetered = true;
    windows.push(...goWindows);
  }

  for (const provider of METERED_OPENCODE_PROVIDERS) {
    if (isLocalOpenCodeProvider(provider, config)) continue;
    const models = meteredOpenCodeModels(config, provider);
    const configured =
      models.length > 0 ||
      connected.has(provider) ||
      Boolean(configProvider(config, provider)) ||
      Boolean(process.env[providerEnvName(provider)]);
    if (!configured) continue;
    sawMetered = true;

    const keys = await readOpenCodeProviderKeys(provider, config);
    const name = providerLabel(provider);
    if (!keys.length) {
      notes.push(`No readable key for ${name}.`);
      continue;
    }
    if (keys.length > 1) notes.push(`${name} keys may share an account balance.`);
    for (const [index, key] of keys.entries()) {
      const label = keys.length > 1 ? `${name} · Key ${index + 1}` : name;
      const reading = provider === "openrouter"
        ? await readOpenRouterUsage(key)
        : await readDeepSeekUsage(key);
      if (!reading) {
        readError = true;
        notes.push(`${label} unavailable.`);
        continue;
      }
      for (const window of reading.windows) {
        windows.push({
          ...window,
          label: window.label.replace(name, label).replace(/(Key \d+) key limit/, "$1 limit"),
        });
      }
    }
  }

  if (!sawMetered) return null;

  const balanceOnly = windows.find(
    (window) => window.remainingPercent === null && window.detail,
  );
  const status =
    windows.length > 0
      ? statusFromWindows(
          windows,
          windows.some((window) => window.remainingPercent === 0)
            ? "exhausted"
            : readError ? "error" : "ok",
        )
      : readError
        ? "error"
        : "unavailable";

  return {
    id: "opencode",
    name: "OpenCode",
    kind: "metered",
    status,
    installed: true,
    summary:
      windows.length > 0
        ? summaryFromWindows(
            windows,
            balanceOnly?.detail ?? "Metered OpenCode models",
          )
        : "Metered OpenCode models are configured, but remaining usage is unread",
    windows,
    notes:
      notes.join(" ") ||
      "Only metered models are included.",
    source: "live",
  };
}

function providerLabel(provider: string): string {
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "deepseek") return "DeepSeek";
  return provider;
}

function providerEnvName(provider: string): string {
  if (provider === "openrouter") return "OPENROUTER_API_KEY";
  if (provider === "deepseek") return "DEEPSEEK_API_KEY";
  return "";
}

async function readOpenCodeConfig(): Promise<Record<string, unknown> | null> {
  for (const filePath of [
    home(".config", "opencode", "opencode.jsonc"),
    home(".config", "opencode", "opencode.json"),
    home(".opencode", "opencode.json"),
  ]) {
    try {
      const parsed = JSON.parse(stripJsonc(await readFile(filePath, "utf8")));
      const record = asRecord(parsed);
      if (record) return record;
    } catch {
      // Try the next config path.
    }
  }
  return null;
}

function configProvider(
  config: Record<string, unknown> | null,
  provider: string,
): Record<string, unknown> | null {
  if (!config) return null;
  return (
    asRecord(nested(config, ["providers", provider])) ??
    asRecord(nested(config, ["provider", provider]))
  );
}

function meteredOpenCodeModels(
  config: Record<string, unknown> | null,
  provider: string,
): string[] {
  const models = new Set<string>();
  const defaultModel =
    typeof config?.model === "string" ? config.model : null;
  if (defaultModel?.startsWith(`${provider}/`)) models.add(defaultModel);

  const configured = asRecord(configProvider(config, provider)?.models);
  if (configured) {
    for (const [id, value] of Object.entries(configured)) {
      const model = asRecord(value);
      if (model?.disabled === true) continue;
      models.add(id.includes("/") ? id : `${provider}/${id}`);
    }
  }
  return [...models];
}

function isLocalOpenCodeProvider(
  provider: string,
  config: Record<string, unknown> | null,
): boolean {
  if (LOCAL_OPENCODE_PROVIDERS.has(provider)) return true;
  const settings =
    asRecord(configProvider(config, provider)?.settings) ??
    asRecord(configProvider(config, provider)?.options);
  const base =
    (typeof settings?.baseURL === "string" && settings.baseURL) ||
    (typeof settings?.baseUrl === "string" && settings.baseUrl) ||
    "";
  return /^(https?:\/\/)?(127\.0\.0\.1|localhost)(:|\/|$)/i.test(base);
}

async function listOpenCodeIntegrations(): Promise<Set<string>> {
  const found = new Set<string>();
  const auth = asRecord(await readJson(home(".local", "share", "opencode", "auth.json")));
  if (auth) {
    for (const key of Object.keys(auth)) found.add(key);
  }

  const db = await openCodeDatabasePath();
  if (db) {
    const stdout = await runCli(
      "sqlite3",
      [
        "-readonly",
        db,
        "SELECT DISTINCT integration_id FROM credential WHERE integration_id IS NOT NULL;",
      ],
      4000,
    );
    for (const line of stdout?.split("\n") ?? []) {
      const id = line.trim();
      if (id) found.add(id);
    }
  }
  return found;
}

async function openCodeDatabasePath(): Promise<string | null> {
  if (process.env.OPENCODE_DB && (await exists(process.env.OPENCODE_DB))) {
    return process.env.OPENCODE_DB;
  }
  const fallback = home(".local", "share", "opencode", "opencode.db");
  return (await exists(fallback)) ? fallback : null;
}

async function readOpenCodeProviderKeys(
  provider: (typeof METERED_OPENCODE_PROVIDERS)[number],
  config: Record<string, unknown> | null,
): Promise<string[]> {
  const keys = new Set<string>();
  const add = (key: string | null | undefined) => {
    if (key?.trim()) keys.add(key.trim());
  };
  const db = await openCodeDatabasePath();
  if (db) {
    const stdout = await runCli("sqlite3", [
      "-readonly", "-json", db,
      `SELECT value FROM credential WHERE integration_id = '${provider}' AND active = 1 ORDER BY time_created, id;`,
    ], 4000);
    if (stdout) {
      try {
        const rows = JSON.parse(stdout);
        if (Array.isArray(rows)) {
          for (const row of rows) add(keyFromCredentialValue(stringField(row, ["value"]) ?? ""));
        }
      } catch {
        // Older SQLite versions may not support JSON output.
      }
    }
  }

  const auth = await readJson(home(".local", "share", "opencode", "auth.json"));
  add(stringField(auth, [provider, "key"]) ?? stringField(auth, [provider, "access"]));
  const settings = asRecord(configProvider(config, provider)?.settings) ??
    asRecord(configProvider(config, provider)?.options);
  add(resolveConfiguredSecret(settings?.apiKey, provider));
  add(process.env[providerEnvName(provider)]);
  return [...keys];
}

function keyFromCredentialValue(raw: string): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return (
      stringField(parsed, ["key"]) ??
      stringField(parsed, ["access"]) ??
      null
    );
  } catch {
    return null;
  }
}

function resolveConfiguredSecret(value: unknown, provider: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // Never forward arbitrary local files or unrelated environment variables.
  if (trimmed.startsWith("{")) {
    const name = providerEnvName(provider);
    return trimmed === `{env:${name}}` ? process.env[name]?.trim() || null : null;
  }
  return trimmed || null;
}

async function readOpenCodeGoWindows(): Promise<UsageWindow[]> {
  const limitsText = await runCli(
    "opencode",
    ["api", "get", "/api/experimental/usage/limits"],
    10000,
  );
  if (!limitsText) return [];
  try {
    const limits = JSON.parse(limitsText);
    const data = nested(limits, ["data"]);
    const source = asRecord(data) ?? asRecord(limits);
    const windows: UsageWindow[] = [];
    for (const [label, key] of [
      ["Go 5-hour", "rolling"],
      ["Go weekly", "weekly"],
      ["Go monthly", "monthly"],
    ] as const) {
      const window =
        asRecord(nested(source, ["go", key])) ??
        asRecord(nested(limits, ["go", key]));
      if (!window) continue;
      windows.push({
        label,
        remainingPercent: remainingFromUsed(asNumber(window.percent)),
        resetsAt: isoFromUnknown(window.resetsAt),
      });
    }
    return windows;
  } catch {
    return [];
  }
}

async function readOpenRouterUsage(
  key: string,
): Promise<{ windows: UsageWindow[] } | null> {
  const payload = await fetchJson("https://openrouter.ai/api/v1/key", {
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
    },
  });
  const data = asRecord(nested(payload, ["data"])) ?? asRecord(payload);
  if (!data) return null;

  const windows: UsageWindow[] = [];
  const limit = asNumber(data.limit);
  const remaining = asNumber(data.limit_remaining);
  if (limit !== null && limit > 0 && remaining !== null) {
    windows.push({
      label: "OpenRouter key limit",
      remainingPercent: clampPercent((remaining / limit) * 100),
      resetsAt: null,
      detail: `$${remaining.toFixed(2)} left of $${limit.toFixed(2)}${
        ["daily", "weekly", "monthly"].includes(String(data.limit_reset)) ? `, resets ${data.limit_reset}` : ""
      }`,
    });
  }

  const free = asRecord(data.free_model_daily_requests);
  const freeLimit = asNumber(free?.limit);
  const freeRemaining = asNumber(free?.remaining);
  if (freeLimit !== null && freeLimit > 0 && freeRemaining !== null) {
    windows.push({
      label: "OpenRouter free models today",
      remainingPercent: clampPercent((freeRemaining / freeLimit) * 100),
      resetsAt: null,
      detail: `${Math.round(freeRemaining)} of ${Math.round(freeLimit)} free requests left`,
    });
  }

  if (windows.length === 0) {
    const credits = await fetchJson("https://openrouter.ai/api/v1/credits", {
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });
    const creditData = asRecord(nested(credits, ["data"])) ?? asRecord(credits);
    const total = asNumber(creditData?.total_credits);
    const used = asNumber(creditData?.total_usage);
    if (total !== null && used !== null) {
      const left = Math.max(0, total - used);
      windows.push({
        label: "OpenRouter credits",
        remainingPercent: total > 0 ? clampPercent((left / total) * 100) : null,
        resetsAt: null,
        detail: `$${left.toFixed(2)} left of $${total.toFixed(2)} purchased`,
      });
    }
  }

  if (windows.length === 0) {
    return {
      windows: [
        {
          label: "OpenRouter",
          remainingPercent: null,
          resetsAt: null,
          detail: "This key has no spending cap, and account credits were not readable.",
        },
      ],
    };
  }
  return { windows };
}

async function readDeepSeekUsage(
  key: string,
): Promise<{ windows: UsageWindow[] } | null> {
  const payload = await fetchJson("https://api.deepseek.com/user/balance", {
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
    },
  });
  const record = asRecord(payload);
  if (!record) return null;
  const balances = Array.isArray(record.balance_infos) ? record.balance_infos : [];
  const rows = balances
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  const preferred =
    rows.find((row) => row.currency === "USD") ?? rows[0] ?? null;
  const amount = asNumber(preferred?.total_balance);
  if (amount === null) return null;
  const currency =
    preferred?.currency === "CNY" ? "CNY" : preferred?.currency === "USD" ? "USD" : "credits";
  const available = record.is_available !== false && amount > 0;
  return {
    windows: [
      {
        label: "DeepSeek balance",
        remainingPercent: available ? null : 0,
        resetsAt: null,
        detail: `${amount.toFixed(2)} ${currency} left`,
      },
    ],
  };
}

function stripJsonc(input: string): string {
  let out = "";
  let index = 0;
  let quote: string | null = null;
  while (index < input.length) {
    const char = input[index];
    const next = input[index + 1];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < input.length && input[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (
        index < input.length &&
        !(input[index] === "*" && input[index + 1] === "/")
      ) {
        index += 1;
      }
      index += 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function memoryDetail(payload: unknown) {
  const used = stringField(payload, ["model_memory_used_formatted"]);
  const max = stringField(payload, ["model_memory_max_formatted"]);
  const size = /^\d+(?:\.\d+)?\s*[KMGT]?i?B$/i;
  return used && max && size.test(used) && size.test(max)
    ? `${used} used of ${max}`
    : undefined;
}

async function collectOmlx(): Promise<ToolUsage | null> {
  const settingsPath = home(".omlx", "settings.json");
  const installed =
    (await exists(home(".omlx"))) || (await which("omlx")) !== null;
  if (!installed) return null;

  const settings = asRecord(await readJson(settingsPath));
  const server = asRecord(settings?.server);
  const port = asNumber(server?.port) ?? asNumber(settings?.port) ?? 8001;
  if (port < 1 || port > 65535) {
    return unavailable("omlx", "oMLX", "local", "oMLX port in settings is invalid");
  }

  const auth = asRecord(settings?.auth);
  const apiKey =
    (typeof settings?.api_key === "string" && settings.api_key) ||
    (typeof settings?.apiKey === "string" && settings.apiKey) ||
    (typeof server?.api_key === "string" && server.api_key) ||
    (typeof auth?.api_key === "string" && auth.api_key) ||
    (typeof auth?.apiKey === "string" && auth.apiKey) ||
    process.env.OMLX_API_KEY ||
    "";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const payload =
    (await fetchJson(`http://127.0.0.1:${port}/api/status`, { headers })) ??
    (await fetchJson(`http://127.0.0.1:${port}/health`, {
      headers: { Accept: "application/json" },
    }));
  if (!payload) {
    return {
      id: "omlx",
      name: "oMLX",
      kind: "local",
      status: "offline",
      installed: true,
      summary: "oMLX is installed, but the local server is not responding",
      windows: [],
      notes: "Start oMLX to see available memory.",
      source: "live",
    };
  }

  const used =
    asNumber(nested(payload, ["model_memory_used"])) ??
    asNumber(nested(payload, ["current_model_memory"]));
  const max =
    asNumber(nested(payload, ["model_memory_max"])) ??
    asNumber(nested(payload, ["final_ceiling"]));
  const remaining =
    used !== null && max && max > 0 ? clampPercent(((max - used) / max) * 100) : null;
  const loaded =
    asNumber(nested(payload, ["models_loaded"])) ??
    asNumber(nested(payload, ["loaded_count"]));
  const windows: UsageWindow[] =
    remaining === null
      ? []
      : [
          {
            label: "Model memory",
            remainingPercent: remaining,
            resetsAt: null,
            detail: memoryDetail(payload),
          },
        ];

  return {
    id: "omlx",
    name: "oMLX",
    kind: "local",
    status: loaded === 0 ? "offline" : "ok",
    installed: true,
    summary:
      loaded === null
        ? "Local runtime, no subscription quota"
        : loaded === 0
          ? "Server is up, no model loaded right now"
          : `${loaded} model${loaded === 1 ? "" : "s"} loaded`,
    windows,
    notes: "Local capacity, not a cloud allowance.",
    source: "live",
  };
}

async function collectOllama(): Promise<ToolUsage | null> {
  const installed =
    (await which("ollama")) !== null || (await exists(home(".ollama")));
  if (!installed) return null;
  const ps = await runCli("ollama", ["ps"], 5000);
  const list = await runCli("ollama", ["list"], 5000);
  if (!ps && !list) {
    return {
      id: "ollama",
      name: "Ollama",
      kind: "local",
      status: "offline",
      installed: true,
      summary: "Ollama is installed, but the local service did not answer",
      windows: [],
      source: "live",
    };
  }
  const loadedLines = (ps ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.toLowerCase().startsWith("name"));
  return {
    id: "ollama",
    name: "Ollama",
    kind: "local",
    status: loadedLines.length ? "ok" : "offline",
    installed: true,
    summary: loadedLines.length
      ? `${loadedLines.length} model${loadedLines.length === 1 ? "" : "s"} loaded`
      : "Installed, no model loaded right now",
    windows: [],
    notes: "Local runtime, no subscription quota.",
    source: "live",
  };
}

async function collectLmStudio(): Promise<ToolUsage | null> {
  const installed =
    (await which("lms")) !== null || (await exists(home(".lmstudio")));
  if (!installed) return null;
  const ps = await runCli("lms", ["ps"], 5000);
  if (!ps) {
    return {
      id: "lmstudio",
      name: "LM Studio",
      kind: "local",
      status: "offline",
      installed: true,
      summary: "LM Studio is installed, but the local server did not answer",
      windows: [],
      source: "live",
    };
  }
  const loaded = ps
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/no models|identifier/i.test(line));
  return {
    id: "lmstudio",
    name: "LM Studio",
    kind: "local",
    status: loaded.length ? "ok" : "offline",
    installed: true,
    summary: loaded.length
      ? `${loaded.length} model line${loaded.length === 1 ? "" : "s"} reported`
      : "Installed, no model loaded right now",
    windows: [],
    notes: "Local runtime, no subscription quota.",
    source: "live",
  };
}

async function readClaudeToken(): Promise<string | null> {
  const creds = await readJson(home(".claude", ".credentials.json"));
  return stringField(creds, ["claudeAiOauth", "accessToken"]);
}

export async function claudeHistoryFallback(): Promise<ToolUsage | null> {
  const history = asRecord(
    await readJson(
      home("Library", "Application Support", "Claude", "plan-usage-history.json"),
    ),
  );
  const samples = Array.isArray(history?.samples) ? history.samples : [];
  let sampledAt = "";
  let usage: Record<string, unknown> | null = null;
  for (const sample of samples) {
    const row = asRecord(sample);
    const at = isoFromUnknown(row?.t);
    const entry = asRecord(row?.u);
    if (!at || at < sampledAt || !entry) continue;
    if (asNumber(entry.fh) === null && asNumber(entry.sd) === null) continue;
    sampledAt = at;
    usage = entry;
  }
  if (!usage) return null;
  const windows: UsageWindow[] = [];
  const five = asNumber(usage.fh);
  const weekly = asNumber(usage.sd);
  if (five !== null) {
    windows.push({
      label: "5-hour",
      remainingPercent: remainingFromUsed(five),
      resetsAt: null,
    });
  }
  if (weekly !== null) {
    windows.push({
      label: "Weekly",
      remainingPercent: remainingFromUsed(weekly),
      resetsAt: null,
    });
  }
  if (windows.length === 0) return null;
  return {
    id: "claude",
    name: "Claude Code",
    kind: "metered",
    status: statusFromWindows(windows),
    installed: true,
    summary: summaryFromWindows(windows, "Claude desktop usage history"),
    windows,
    claudeHistoryAt: sampledAt,
    source: "live",
  };
}

async function codexSessionFallback(): Promise<ToolUsage | null> {
  const root = home(".codex", "sessions");
  if (!(await exists(root))) return null;
  const newest = await newestFile(root, ".jsonl");
  if (!newest) return null;
  const text = await readFile(/* turbopackIgnore: true */ newest, "utf8").catch(
    () => "",
  );
  let last: Record<string, unknown> | null = null;
  for (const line of text.split("\n")) {
    if (!line.includes("rate_limit") && !line.includes("used_percent")) continue;
    try {
      const found = findRateLimits(JSON.parse(line));
      if (found) last = found;
    } catch {
      // Skip malformed session lines.
    }
  }
  if (!last) return null;

  const windows: UsageWindow[] = [];
  for (const [fallback, key] of [
    ["Primary", "primary"],
    ["Secondary", "secondary"],
  ] as const) {
    const window = asRecord(last[key]);
    if (!window) continue;
    const resetsAt = isoFromUnknown(window.resets_at);
    if (!resetsAt || asNumber(window.used_percent) === null) continue;
    const minutes = asNumber(window.window_minutes);
    const label =
      minutes === 300 ? "5-hour" : minutes === 10080 ? "Weekly" : fallback;
    windows.push({
      label,
      remainingPercent: remainingFromUsed(asNumber(window.used_percent)),
      resetsAt,
    });
  }
  if (windows.length === 0) return null;
  return {
    id: "codex",
    name: "Codex",
    kind: "metered",
    status: statusFromWindows(windows),
    installed: true,
    summary: summaryFromWindows(windows, "Codex session rate limits"),
    windows,
    notes: "From the latest Codex session.",
    source: "live",
  };
}

function findRateLimits(value: unknown): Record<string, unknown> | null {
  // Only accept Codex telemetry, never nested JSON from a prompt or a tool result.
  const event = asRecord(value);
  const payload = asRecord(event?.payload);
  if (event?.type !== "event_msg" || payload?.type !== "token_count") return null;
  const limits = asRecord(payload.rate_limits);
  if (!limits || (limits.limit_id != null && limits.limit_id !== "codex")) return null;
  return limits;
}

async function newestFile(root: string, suffix: string): Promise<string | null> {
  const found: { file: string; mtime: number }[] = [];
  async function walk(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        const info = await stat(full).catch(() => null);
        if (info) found.push({ file: full, mtime: info.mtimeMs });
      }
    }
  }
  await walk(root);
  found.sort((a, b) => b.mtime - a.mtime);
  return found[0]?.file ?? null;
}

// CLI output can include account identifiers and diagnostics. Only display known terms.
function quotaLabel(value: unknown, fallback: string, prefix = ""): string {
  if (typeof value !== "string") return fallback;
  const words = value.toLowerCase().split(/[ _-]+/);
  const terms = new Set([
    "claude", "sonnet", "opus", "haiku", "gemini", "pro", "flash", "grok",
    "models", "all", "other", "requests", "tokens", "quota", "usage",
    "hour", "hours", "5", "5h", "day", "week", "month", "daily", "weekly", "monthly",
  ]);
  if (!words.length || words.length > 6 || !words.every((word) => terms.has(word))) return fallback;
  const label = words.join(" ").replace("5 hour", "5-hour");
  return prefix + label.charAt(0).toUpperCase() + label.slice(1);
}

function windowsFromUsageText(text: string): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const line of text.split("\n")) {
    const remaining = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!remaining) continue;
    const label = line
      .replace(remaining[0], "")
      .replace(/remaining|left|reset.*$/i, "")
      .replace(/[|:–-]+/g, " ")
      .trim();
    if (!label) continue;
    windows.push({
      label: quotaLabel(label, `Quota ${windows.length + 1}`),
      remainingPercent: clampPercent(Number(remaining[1])),
      resetsAt: null,
    });
  }
  return windows.slice(0, 8);
}

function windowsFromLoosePayload(payload: unknown): UsageWindow[] {
  const windows: UsageWindow[] = [];

  const visit = (value: unknown, labelHint: string) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, labelHint);
      return;
    }
    const record = asRecord(value);
    if (!record) return;

    const remaining =
      remainingFromFraction(asNumber(record.remainingFraction)) ??
      remainingFromUsed(asNumber(record.used_percent ?? record.usedPercent ?? record.percent)) ??
      (asNumber(record.remainingPercent) !== null
        ? clampPercent(asNumber(record.remainingPercent) as number)
        : null);
    const label = quotaLabel(
      record.displayName ??
        record.label ??
        record.bucketId ??
        record.window ??
        record.modelId ??
        labelHint,
      `Quota ${windows.length + 1}`,
    );
    if (remaining !== null) {
      windows.push({
        label,
        remainingPercent: remaining,
        resetsAt: isoFromUnknown(record.resetTime ?? record.resetsAt ?? record.reset_at),
      });
    }

    for (const [key, child] of Object.entries(record)) {
      if (child && typeof child === "object") visit(child, key);
    }
  };

  visit(payload, "Quota");
  const seen = new Set<string>();
  return windows.filter((window) => {
    const key = `${window.label}:${window.remainingPercent}:${window.resetsAt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
}
