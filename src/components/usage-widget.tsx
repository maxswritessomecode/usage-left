"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PanelsTopLeft, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ToolUsage, UsageSnapshot } from "@/lib/usage/types";

type WidgetProps = {
  snapshot: UsageSnapshot;
  tools: ToolUsage[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
};

type FloatingWindow = Window & {
  documentPictureInPicture?: {
    requestWindow: (options: { width: number; height: number }) => Promise<Window>;
  };
};

export function UsageWidget({ snapshot, tools, loading, error, refresh }: WidgetProps) {
  const [popup, setPopup] = useState<Window | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!popup) return;
    const close = () => setPopup(null);
    popup.addEventListener("pagehide", close);
    return () => {
      popup.removeEventListener("pagehide", close);
      popup.close();
    };
  }, [popup]);

  async function openWidget() {
    if (popup && !popup.closed) {
      popup.focus();
      return;
    }
    const pip = (window as FloatingWindow).documentPictureInPicture;
    let target: Window | null = null;
    if (pip) {
      try {
        target = await pip.requestWindow({ width: 350, height: 510 });
      } catch {
        // Some browsers restrict picture-in-picture in embedded tabs.
      }
    }
    target ??= window.open("", "_blank", "popup,width=350,height=510");
    setBlocked(!target);
    if (!target) return;
    target.document.title = "Usage left";
    target.document.documentElement.className = "dark";
    for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) {
      target.document.head.append(node.cloneNode(true));
    }
    setPopup(target);
  }

  return (
    <>
      <Button size="lg" variant="outline" onClick={openWidget} aria-label="Open widget" title="Open widget">
        <PanelsTopLeft /><span className="hidden sm:inline">Widget</span>
      </Button>
      {blocked && <span role="alert" className="text-xs">Allow pop-ups for the widget.</span>}
      {popup && createPortal(
        <main className="p-3 text-sm">
          <header className="mb-2 flex items-center gap-2">
            <strong>Usage left</strong>
            <span className="signal" data-mode={snapshot.mode}>{snapshot.mode === "sample" ? "Sample" : "Local"}</span>
            <Button className="ml-auto" variant="ghost" size="icon" onClick={refresh} disabled={loading} aria-label="Refresh widget">
              <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => popup.close()} aria-label="Close widget"><X /></Button>
          </header>
          {error && <p role="alert">{error}</p>}
          {!tools.length && <p>Show tools from Manage tools on the dashboard.</p>}
          {tools.map((tool) => {
            const lowest = tool.windows.filter((w) => w.remainingPercent !== null)
              .sort((a, b) => Number(a.remainingPercent) - Number(b.remainingPercent))[0];
            return (
              <details key={tool.id} className="border-t py-2">
                <summary className="cursor-pointer">
                  <span className="signal float-right" data-status={tool.status}>
                    {lowest ? `${lowest.remainingPercent}% left` : tool.kind === "local" && tool.status === "offline" ? "Idle" : tool.status}
                  </span>
                  {tool.name}
                  <span className="block pl-4 text-xs text-muted-foreground">{tool.claudeHistoryAt ? tool.summary : lowest?.label ?? tool.summary}</span>
                </summary>
                {tool.windows.map((w, i) => (
                  <div key={i} className="flex justify-between gap-2 py-1 pl-4 text-xs">
                    <span>{w.label}</span>
                    <span>{w.remainingPercent === null ? w.detail ?? "Unknown" : tool.id === "claude" ? `${100 - w.remainingPercent}% used · ${w.remainingPercent}% left` : `${w.remainingPercent}% left`}</span>
                  </div>
                ))}
                {tool.notes && <p className="pl-4 text-xs text-muted-foreground">{tool.notes}</p>}
              </details>
            );
          })}
          <p className="pt-2 text-center text-xs text-muted-foreground">
            Updated {new Date(snapshot.collectedAt).toLocaleTimeString()}
          </p>
        </main>,
        popup.document.body,
      )}
    </>
  );
}
