"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Asterisk, Box, Braces, ChevronUp, Clock3,
  Cpu, Database, Gauge, Layers3, Orbit, RefreshCw, Terminal, Timer,
} from "lucide-react";
import { UsageWidget } from "./usage-widget";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { currentReading, hasReset } from "@/lib/usage/reset";
import type { ToolUsage, UsageSnapshot } from "@/lib/usage/types";

type Filter = "all" | "metered" | "local" | "attention";

const requestOptions = {
  cache: "no-store",
  headers: { "X-Usage-Left": "dashboard" },
} as const;

const metrics = [
  { key: "attention", label: "Need attention", icon: AlertCircle },
  { key: "metered", label: "Metered tools", icon: Gauge },
  { key: "local", label: "Local runtimes", icon: Cpu },
] as const;

const toolIcons = {
  claude: Asterisk, codex: Terminal, "grok-build": Orbit, antigravity: ChevronUp,
  opencode: Braces, omlx: Layers3, ollama: Box, lmstudio: Database,
};

function matches(tool: ToolUsage, filter: Filter) {
  if (filter === "attention") return tool.status !== "ok";
  return filter === "all" || tool.kind === filter;
}

export function UsageDashboard() {
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [now, setNow] = useState(0);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/usage?refresh=1", requestOptions);
      if (!response.ok) {
        throw new Error("Usage request failed");
      }
      const data = (await response.json()) as UsageSnapshot;
      setSnapshot(data);
      setNow(Date.now());
    } catch {
      setError("Could not load usage. Refresh to try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/api/usage", requestOptions)
      .then(async (response) => {
        if (!response.ok) throw new Error("Usage request failed");
        return (await response.json()) as UsageSnapshot;
      })
      .then((data) => {
        if (!cancelled) {
          setSnapshot(data);
          setNow(Date.now());
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not load usage. Refresh to try again.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [relative, setRelative] = useState(true);
  useEffect(() => {
    if (!snapshot) return;
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (snapshot.tools.some((tool) => hasReset(tool, time))) {
        clearInterval(timer);
        void load();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [snapshot]);

  const time = Math.max(now, snapshot ? Date.parse(snapshot.collectedAt) : 0);
  const readings = useMemo(
    () => snapshot?.tools.map((tool) => currentReading(tool, time)) ?? [],
    [snapshot, time],
  );
  const tools = readings.filter((tool) => matches(tool, filter));

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:gap-6 sm:px-7 sm:py-10">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="brand size-10 shrink-0 sm:size-12" aria-hidden />
          <div>
            <h1 className="text-xl font-semibold tracking-tight sm:text-3xl">Usage left</h1>
            <p className="hidden text-sm text-muted-foreground sm:block">
              AI tool allowances and local runtimes
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3">
          <span className="hidden text-xs text-muted-foreground sm:block" aria-live="polite">
            {snapshot ? `Updated ${formatWhen(snapshot.collectedAt, true)}` : "Checking tools…"}
          </span>
          {snapshot && <UsageWidget snapshot={snapshot} tools={readings} loading={loading} error={error} refresh={load} />}
          <Button size="lg" onClick={() => void load()} disabled={loading} variant="outline">
            <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} />
            Refresh
          </Button>
        </div>
      </header>

      {snapshot && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="signal" data-mode={snapshot.mode}>
            {snapshot.mode === "sample" ? "Sample data" : "Local readings"}
          </span>
          <span>{snapshot.mode === "sample"
            ? "Preview only. No live account readings."
            : "Read on this Mac"}</span>
          <span className="basis-full pt-1 sm:hidden">Updated {formatWhen(snapshot.collectedAt, true)}</span>
        </div>
      )}

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          {error}
        </div>
      ) : null}

      <section aria-label="Filter by summary" className="grid grid-cols-3 gap-2 sm:gap-4">
        {metrics.map(({ key, label, icon: Icon }) => {
          const count = snapshot ? readings.filter((tool) => matches(tool, key)).length : undefined;
          const total = snapshot?.tools.length ?? 0;
          return (
            <button key={key} className="metric" data-filter={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(filter === key ? "all" : key)}>
              <span className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
                <Icon className="hidden size-4 sm:block" />{label}
              </span>
              <span className="mt-1 block text-2xl font-semibold tabular-nums sm:text-3xl">
                {count ?? "—"}
              </span>
              <svg className="dial" viewBox="0 0 64 64" aria-hidden>
                {Array.from({ length: 32 }, (_, i) => (
                  <path key={i} d="M32 3v8" transform={`rotate(${i * 11.25} 32 32)`}
                    stroke={total && i < Math.round((count ?? 0) / total * 32) ? "currentColor" : "#333945"}
                    strokeWidth="3" />
                ))}
              </svg>
            </button>
          );
        })}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
          <TabsList aria-label="Filter tools">
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="attention">Attention</TabsTrigger>
            <TabsTrigger value="metered">Metered</TabsTrigger>
            <TabsTrigger value="local">Local</TabsTrigger>
          </TabsList>
        </Tabs>
        {tools.some((tool) => tool.windows.some((w) => w.resetsAt)) && (
          <button className="time-toggle" aria-pressed={relative}
            onClick={() => setRelative(!relative)}>
            {relative ? <Timer size={15} /> : <Clock3 size={15} />}
            {relative ? "Countdown" : "Reset time"}
          </button>
        )}
      </div>

      {loading && !snapshot ? (
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              key={index}
              className="h-48 animate-pulse rounded-xl bg-muted"
            />
          ))}
        </div>
      ) : null}

      {!loading && tools.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No tools in this view</CardTitle>
            <CardDescription>
              Switch filters, or refresh after signing in to a tool.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool.id} tool={tool}
              now={relative ? time : null} />
          ))}
        </div>
      )}
    </main>
  );
}

function ToolCard({ tool, now }: { tool: ToolUsage; now: number | null }) {
  const Icon = toolIcons[tool.id as keyof typeof toolIcons] ?? Box;
  return (
    <Card className="tool" data-tool={tool.id}>
      <CardHeader>
        <div className="flex items-center gap-3">
          <span className="tool-icon"><Icon size={22} strokeWidth={2.3} /></span>
          <div className="min-w-0 flex-1">
            <CardTitle className="font-semibold">{tool.name}
              {tool.source === "sample" && (
                <span className="ml-2 inline-block align-middle text-[10px] font-medium tracking-wider text-indigo-300 uppercase">Sample</span>
              )}
            </CardTitle>
            <CardDescription className="mt-0.5 text-[13px]">{tool.summary}</CardDescription>
          </div>
          <span className="signal" data-status={tool.status}>{statusLabel(tool.status)}</span>
        </div>
      </CardHeader>
      {(tool.windows.length > 0 || tool.notes) && (
        <CardContent className={tool.id === "antigravity" ? "grid gap-5 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2" : "flex flex-1 flex-col gap-5"}>
          {tool.windows.map((window, index) => {
            const { label, remainingPercent: percent, detail, resetsAt } = window;
            const level = percent === 0 ? "empty" : percent !== null && percent < 30 ? "low" : "normal";
            return (
              <div key={label + index} className="meter space-y-2" data-level={level}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                  <span>{label}</span>
                  <span className="amount text-right font-mono text-[13px] font-medium">
                    {percent === null ? (detail ?? "Unknown") : `${percent}% left`}
                  </span>
                </div>
                {percent !== null && <Progress aria-label={`${tool.name} ${label} left`} value={percent} />}
                {(resetsAt || (detail && percent !== null)) && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {percent !== null && detail}
                    {resetsAt && (
                      <time dateTime={resetsAt} title={formatWhen(resetsAt)} className="flex items-center gap-1.5">
                        <Clock3 size={12} />
                        {now === null ? `Resets ${formatWhen(resetsAt)}` : countdown(resetsAt, now)}
                      </time>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {tool.notes && <p className="mt-auto border-t pt-3 text-xs leading-5 text-muted-foreground">{tool.notes}</p>}
        </CardContent>
      )}
    </Card>
  );
}

function countdown(value: string, now: number) {
  const minutes = Math.ceil((Date.parse(value) - now) / 60_000);
  if (minutes <= 0) return "Reset due · Refresh to check";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `Resets in ${days}d ${hours % 24}h`;
  return `Resets in ${hours ? hours + "h " : ""}${minutes % 60}m`;
}

function statusLabel(status: ToolUsage["status"]) {
  switch (status) {
    case "ok":
      return "OK";
    case "low":
      return "Low";
    case "exhausted":
      return "Empty";
    case "offline":
      return "Idle";
    case "unavailable":
      return "No reading";
    case "error":
      return "Error";
  }
}

function formatWhen(value: string, short = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: short ? undefined : "short",
    day: short ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: short ? undefined : "short",
    second: short ? "2-digit" : undefined,
  }).format(date);
}
