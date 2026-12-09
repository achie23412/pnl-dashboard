"use client"
import { useEffect, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Button, EmptyState, Notice } from "@/components/ui"

type Priority = "high" | "medium" | "low"
type Category = "data" | "automation" | "dashboard" | "tracking" | "security"

interface Suggestion {
  id: string
  title: string
  description: string
  priority: Priority
  category: Category
  action?: string
  impact: string
}

const PRIORITY_CONFIG: Record<Priority, { label: string; tone: "red" | "amber" | "blue" }> = {
  high: { label: "High", tone: "red" },
  medium: { label: "Medium", tone: "amber" },
  low: { label: "Low", tone: "blue" },
}

const CATEGORY_LABEL: Record<Category, string> = {
  data: "Data",
  automation: "Automation",
  dashboard: "Dashboard",
  tracking: "Tracking",
  security: "Security",
}

export default function AdvisorPage() {
  const [filter, setFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [items, setItems] = useState<Suggestion[]>([])
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Deep link from other pages: ?show=high|medium|low
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "high" || v === "medium" || v === "low") setFilter({ mode: "include", values: [v] })
  }, [])

  useEffect(() => {
    fetch("/api/advisor", { cache: "no-store" })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        setItems(j.items || [])
        setCheckedAt(j.checkedAt || null)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
  }, [])

  const visible = items.filter(
    (s) => !dismissed.has(s.id) && passes(filter, s.priority)
  )
  const highCount = items.filter((s) => !dismissed.has(s.id) && s.priority === "high").length
  const medCount = items.filter((s) => !dismissed.has(s.id) && s.priority === "medium").length
  const lowCount = items.filter((s) => !dismissed.has(s.id) && s.priority === "low").length

  // Click a tile → only that priority (click again = all)
  const only = (v: Priority) => filter.mode === "include" && filter.values.length === 1 && filter.values[0] === v
  const tile = (v: Priority) => ({
    sub: only(v) ? "Showing only these · click again for all" : "Click to see only these",
    active: only(v),
    onClick: () => {
      if (only(v)) setFilter(EMPTY_FILTER)
      else {
        setFilter({ mode: "include", values: [v] })
        setTimeout(() => document.getElementById("advisor-cards")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
      }
    },
  })

  return (
    <PageShell
      title="Advisor"
      breadcrumb="Advisor"
      description={`The dashboard checks its data, refreshes and setup. Each card below is something missing or broken right now${checkedAt ? ` (checked ${new Date(checkedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })})` : ""}.`}
      stats={[
        { label: "High priority", value: String(highCount), color: highCount ? "var(--red)" : undefined, ...tile("high") },
        { label: "Medium priority", value: String(medCount), ...tile("medium") },
        { label: "Low priority", value: String(lowCount), ...tile("low") },
      ]}
    >
      <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{visible.length} problem{visible.length !== 1 ? "s" : ""}</span>}>
        <FilterSelect
          label="Priority"
          options={[
            { value: "high", label: "High", count: highCount },
            { value: "medium", label: "Medium", count: medCount },
            { value: "low", label: "Low", count: lowCount },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </FilterBar>

      {error && <Notice tone="error">Could not run the checks: {error}</Notice>}
      {loading && <Notice tone="info">Running checks…</Notice>}

      {/* Suggestion cards */}
      <div id="advisor-cards" className="space-y-3">
        {visible.map((s) => {
          const prio = PRIORITY_CONFIG[s.priority]
          return (
            <Panel key={s.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1.5">
                    <Badge tone={prio.tone}>{prio.label}</Badge>
                    <Badge>{CATEGORY_LABEL[s.category]}</Badge>
                  </div>
                  <h3 className="text-[14.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>
                    {s.title}
                  </h3>
                  <p className="text-[12.5px] mb-2" style={{ color: "var(--text-muted)" }}>
                    {s.description}
                  </p>
                  {s.action && (
                    <div
                      className="text-[12.5px] px-3 py-2 rounded-lg mb-2"
                      style={{
                        background: "rgba(10,132,255,0.08)",
                        border: "1px solid rgba(10,132,255,0.15)",
                        color: "var(--text-muted)",
                      }}
                    >
                      <span className="font-semibold" style={{ color: "var(--text)" }}>
                        What to do:
                      </span>{" "}
                      {s.action}
                    </div>
                  )}
                  <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                    <span className="font-semibold">Why it matters:</span> {s.impact}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDismissed((prev) => { const next = new Set(Array.from(prev)); next.add(s.id); return next })}
                  title="Hide this card until the next visit"
                >
                  Hide
                </Button>
              </div>
            </Panel>
          )
        })}
        {!loading && !error && visible.length === 0 && (
          <EmptyState title={dismissed.size > 0 ? "All cards hidden" : "Nothing to fix"}>
            {dismissed.size > 0
              ? "Hidden cards come back on your next visit if the problem is still there."
              : "All checks pass. The data is up to date and the setup is complete."}
          </EmptyState>
        )}
      </div>
    </PageShell>
  )
}
