"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { Activity, Hammer, MessageSquare, Table2, Telescope } from "lucide-react";
import { AtlasMark } from "@/components/brand/logo";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import type { CatalogModel } from "@/lib/catalog/types";
import type { ConversationHealth } from "@/lib/chat/health";
import { cn } from "@/lib/utils";

// ── Token health badge ────────────────────────────────────────────────────────

export function TokenHealthBadge({ health }: { health: ConversationHealth }) {
  if (health.status === "ok") return null;
  const pct = Math.round(health.usage * 100);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "hidden items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs sm:inline-flex",
            health.status === "critical"
              ? "border-danger/40 text-danger"
              : "border-amber/40 text-amber",
          )}
        >
          <Activity className="size-3" />
          {pct}%
        </span>
      </TooltipTrigger>
      <TooltipContent>
        ~{(health.estimatedTokens / 1000).toFixed(0)}k / {(health.contextWindow / 1000).toFixed(0)}k tokens used.
        {health.status === "critical" && " Consider summarizing."}
      </TooltipContent>
    </Tooltip>
  );
}

// ── Empty state ───────────────────────────────────────────────────────────────

/**
 * Four capabilities, not four prompts.
 *
 * The old cards were example sentences, which answered "what could I type" — a
 * question nobody was stuck on. The one people were stuck on is "what can this
 * thing do", and half the original complaint was that Atlas could already build
 * end to end and nobody knew. So each card names a capability, sets the toggle
 * that enables it, and carries one concrete example of it.
 */
const CAPABILITIES: {
  id: string;
  title: string;
  blurb: string;
  example: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: "ridge" | "shelf";
}[] = [
  {
    id: "build",
    title: "Build something",
    blurb: "Multi-round, with a workspace and a plan you can watch.",
    example: "Build a single-page expense tracker with a chart, then write the README",
    icon: Hammer,
    tone: "shelf",
  },
  {
    id: "analyze",
    title: "Analyse data",
    blurb: "Attach a spreadsheet; get real numbers and a file back.",
    example: "Summarise this CSV by month and give me an .xlsx",
    icon: Table2,
    tone: "ridge",
  },
  {
    id: "research",
    title: "Research",
    blurb: "Several searches, reconciled, with numbered citations.",
    example: "Compare the current open-weight models for tool use",
    icon: Telescope,
    tone: "ridge",
  },
  {
    id: "chat",
    title: "Just talk",
    blurb: "One question, one answer, nothing spent.",
    example: "Explain how OAuth PKCE works",
    icon: MessageSquare,
    tone: "ridge",
  },
];

export function EmptyState({
  onPick,
  disabled,
  model,
}: {
  onPick: (p: string) => void;
  disabled: boolean;
  /** The active model, so the line below can state what it can actually do. */
  model?: CatalogModel;
}) {
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center px-4 py-16 text-center">
      <div className="relative mb-5">
        {/* One CSS keyframe, not a canvas. `constellation.tsx` is the bar for a
            persistent surface, but a second RAF loop competing with it for a
            view that disappears on the first message is the wrong trade. */}
        <div className="atlas-empty-glow absolute -inset-8 rounded-full opacity-30 blur-2xl" />
        <AtlasMark size={56} className="relative" />
      </div>
      <h2 className="font-display text-2xl font-semibold tracking-tight">How can Atlas help?</h2>
      {model && (
        <p className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{model.name}</span>
          {model.capabilities.toolUse !== false && <span>· Tools</span>}
          {model.modalities?.includes("vision") && <span>· Vision</span>}
          {model.capabilities.reasoning && <span>· Reasoning</span>}
          <span>· {Math.round(model.contextWindow / 1000)}k context</span>
        </p>
      )}
      <div className="mt-8 grid w-full gap-3 sm:grid-cols-2">
        {CAPABILITIES.map((c, i) => (
          <motion.button
            key={c.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.06, ease: [0.16, 1, 0.3, 1] }}
            disabled={disabled}
            onClick={() => onPick(c.example)}
            className="surface-card group p-4 text-left transition-all hover:-translate-y-0.5 hover:border-action/40 hover:shadow-lift"
          >
            <div className="mb-1 flex items-center gap-2 text-sm font-medium">
              <c.icon className={cn("size-4", c.tone === "shelf" ? "text-accent" : "text-action")} />
              {c.title}
            </div>
            <p className="text-xs text-muted-foreground">{c.blurb}</p>
            <p className="mt-2 line-clamp-2 text-2xs text-muted-foreground/70 group-hover:text-muted-foreground">
              &ldquo;{c.example}&rdquo;
            </p>
          </motion.button>
        ))}
      </div>
    </div>
  );
}
