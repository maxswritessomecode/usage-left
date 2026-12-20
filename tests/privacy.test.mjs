import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import ts from "typescript";

// Exercise server modules with synthetic credentials and no real CLI, files or network.
function load(file, imports = {}, globals = {}) {
  const source = fs.readFileSync(file, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  const require = (id) => {
    assert.ok(id in imports, "Unexpected import " + id);
    return imports[id];
  };
  new Function("exports", "require", ...Object.keys(globals), outputText)(
    exports, require, ...Object.values(globals),
  );
  return exports;
}

const sample = load("src/lib/usage/sample.ts");
const reset = load("src/lib/usage/reset.ts");
const local = { host: "127.0.0.1:3000", "x-usage-left": "dashboard" };

function route(env, collectUsage) {
  const { GET } = load("src/app/api/usage/route.ts", {
    "@/lib/usage/sample": sample,
    "@/lib/usage/collect": { collectUsage },
  }, { process: { platform: "darwin", env } });
  return (headers) => GET(new Request("http://127.0.0.1:3000/api/usage", { headers }));
}

test("preview never starts collectors and has exactly eight sample tools", async () => {
  const response = await route({}, assert.fail)(local);
  const { mode, tools } = await response.json();
  assert.equal(mode, "sample");
  assert.deepEqual(tools.map((t) => t.id), [
    "claude", "codex", "grok-build", "antigravity", "opencode", "omlx", "ollama", "lmstudio",
  ]);
  assert.ok(tools.every((t) => t.source === "sample"));
});

test("live requests require the local dashboard and never cache responses", async () => {
  let calls = 0;
  const get = route({ USAGE_LEFT_LIVE: "1" }, () => ++calls);
  for (const headers of [
    { host: local.host },
    { ...local, host: "example.com" },
    { ...local, origin: "http://localhost:8000" },
    { ...local, "sec-fetch-site": "cross-site" },
  ]) assert.equal((await get(headers)).status, 403);
  assert.equal(calls, 0);
  const response = await get({ ...local, "sec-fetch-site": "same-origin" });
  assert.equal(await response.json(), 1);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("expired readings are hidden without assuming a full reset", () => {
  const codex = sample.sampleSnapshot().tools[1];
  const time = Date.parse(codex.windows[0].resetsAt);
  assert.equal(reset.currentReading(codex, time - 1), codex);
  const current = reset.currentReading(codex, time);
  assert.equal(current.status, "unavailable");
  assert.deepEqual(current.windows, [codex.windows[1]]);
  assert.doesNotMatch(current.summary, /%/);
});

test("weekly primary is supported and credentials and CLI diagnostics stay private", async () => {
  const secret = "private-fixture";
  const commands = [];
  const execFile = (command, args, options, callback) => {
    commands.push(command);
    callback(null, { stdout: command === "agy" ? secret : "" });
  };
  const requests = [];
  const { collectUsage } = load("src/lib/usage/collect.ts", {
    "./sample": sample, "./reset": reset,
    "node:child_process": { execFile },
    "node:util": { promisify },
    "node:path": path,
    "node:os": { homedir: () => "/fixture" },
    "node:fs/promises": {
      access: async (file) => {
        if (![".codex", ".claude", ".antigravity-ide"].includes(path.basename(file))) throw Error();
      },
      readFile: async (file) => {
        if (file.endsWith(".codex/auth.json")) return JSON.stringify({ access_token: secret });
        throw Error();
      },
    },
  }, {
    process: { platform: "darwin", env: {} },
    fetch: async (url, options) => {
      requests.push([url, options.redirect]);
      return Response.json({
        plan_type: secret,
        rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 604800, reset_at: Date.now() + 86400000 } },
      });
    },
  });
  const snapshot = await collectUsage();
  assert.deepEqual(requests, [["https://chatgpt.com/backend-api/wham/usage", "error"]]);
  assert.ok(!commands.includes("security"));
  assert.ok(!JSON.stringify(snapshot).includes(secret));
  const [weekly] = snapshot.tools.find((tool) => tool.id === "codex").windows;
  assert.equal(weekly.label, "Weekly");
  assert.equal(weekly.remainingPercent, 100);
});

test("Antigravity keeps four windows and OpenCode deduplicates active keys", async () => {
  const groups = ["Gemini Models", "Claude and GPT models"].map((name) => ({
    name, buckets: ["weekly", "5h"].map((window) => ({ window, remaining_fraction: 0.6 })),
  }));
  const keys = ["fixture-a", "fixture-b", "fixture-a"];
  const execFile = (command, args, options, callback) => {
    let stdout = "";
    if (command === "agy") stdout = JSON.stringify({ command: { data: { groups } } });
    if (command === "sqlite3") stdout = args.includes("-json")
      ? JSON.stringify(keys.map((key) => ({ value: JSON.stringify({ key }) })))
      : "openrouter";
    callback(null, { stdout });
  };
  let calls = 0;
  const { collectUsage } = load("src/lib/usage/collect.ts", {
    "./sample": sample, "./reset": reset,
    "node:child_process": { execFile }, "node:util": { promisify }, "node:path": path,
    "node:os": { homedir: () => "/fixture" },
    "node:fs/promises": {
      access: async (file) => {
        if (![".opencode", "opencode.db", ".antigravity-ide"].includes(path.basename(file))) throw Error();
      },
      readFile: async () => { throw Error(); },
    },
  }, {
    process: { env: { OPENROUTER_API_KEY: keys[0] } },
    fetch: async () => {
      calls++;
      return Response.json({ data: { limit: 10, limit_remaining: 5 } });
    },
  });
  const { tools } = await collectUsage();
  assert.equal(calls, 2);
  assert.ok(!JSON.stringify(tools).includes("fixture-"));
  const labels = (id) => tools.find((tool) => tool.id === id).windows.map((w) => w.label);
  assert.deepEqual(labels("opencode"), ["OpenRouter · Key 1 limit", "OpenRouter · Key 2 limit"]);
  assert.deepEqual(labels("antigravity"), [
    "Gemini weekly", "Gemini 5-hour", "Claude / GPT weekly", "Claude / GPT 5-hour",
  ]);
});

test("Claude desktop uses the newest dated sample and preserves zero usage", async () => {
  const now = Date.now();
  const samples = [
    { t: now, u: { fh: 0, sd: 37 } },
    { t: now - 3600000, u: { fh: 80, sd: 19 } },
    { t: now + 1000, u: {} },
  ];
  const { claudeHistoryFallback } = load("src/lib/usage/collect.ts", {
    "./sample": sample, "./reset": reset,
    "node:child_process": { execFile: assert.fail },
    "node:util": { promisify }, "node:path": path,
    "node:os": { homedir: () => "/fixture" },
    "node:fs/promises": {
      readFile: async (file) => {
        assert.equal(path.basename(file), "plan-usage-history.json");
        return JSON.stringify({ samples });
      },
    },
  }, { fetch: assert.fail });
  const tool = await claudeHistoryFallback();
  assert.deepEqual(tool.windows.map((w) => w.remainingPercent), [100, 63]);
  assert.equal(tool.claudeHistoryAt, new Date(now).toISOString());
  assert.match(reset.currentReading(tool, now + 7200000).summary, /2h ago/);
});
