"use client"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { TimeproofPanel } from "@/components/TimeproofPanel"
import { More } from "@/components/Section"
import { useLiveReload } from "@/lib/live"
import { dayName, weekName, type PayWeek } from "@/lib/pay-week"

interface Member {
  user_id: number
  name: string
  email: string
  role: string
  timezone: string
  online: boolean
  last_active: string | null
  today_tracked: { hours: number; minutes: number; display: string }
  today_activity_pct: number
  // Pay weeks, Saturday to Friday (lib/pay-week.ts); null = Hubstaff didn't answer
  week_tracked: string | null
  pay_tracked: string | null
  active_tasks: number
  // CommsLayer reply times in seconds (api/team-hub): null = not linked to a CommsLayer agent
  replies: { today: ReplyTimes | null; week: ReplyTimes | null } | null
}

interface Task {
  id: number
  summary: string
  status: string
  assignee_ids: number[]
  due_at: string | null
  project_id: number
}

interface Project {
  id: number
  name: string
  status: string
}

interface TeamData {
  connected: true
  org_name: string
  members: Member[]
  projects: Project[]
  tasks: Task[]
  stats: {
    total_members: number
    online_now: number
    total_hours_today: string
    total_hours_week: string | null
    total_hours_pay: string | null
    active_tasks: number
    avg_activity_today: number
  }
  pay: { current: PayWeek; last: PayWeek }
  generated_at: string
}

type ApiResponse = TeamData | { connected: false; reason: string }

type ReplyTimes = { first: number | null; avg: number | null; replied: number }
// "7h 33m", "45m"; no replies in the period = "—"
function fmtWait(sec: number | null | undefined) {
  if (!sec) return "—"
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}
function ReplyCell({ r, k }: { r: Member["replies"]; k: "first" | "avg" }) {
  if (!r) return <span style={{ color: "var(--text-dim)" }}>—</span>
  return (
    <div>
      <div className="tabular-nums" style={{ color: "var(--text)" }}>{fmtWait(r.week?.[k])}</div>
      <div className="text-[11px] tabular-nums" style={{ color: "var(--text-dim)" }}>today {fmtWait(r.today?.[k])}</div>
    </div>
  )
}

function fmtTime(iso: string | null) {
  if (!iso) return "—"
  const d = new Date(iso)
  const now = new Date()
  const diffMin = Math.round((now.getTime() - d.getTime()) / 60000)
  if (diffMin < 1) return "just now"
  if (diffMin < 60) return `${diffMin}m ago`
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)}h ago`
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

function activityColor(pct: number) {
  if (pct >= 70) return "var(--green, #4ade80)"
  if (pct >= 40) return "var(--amber, #fbbf24)"
  if (pct > 0) return "var(--red, #ff453a)"
  return "var(--text-dim)"
}

function ActivityBar({ pct }: { pct: number }) {
  return (
    <div className="flex items-center gap-2">
      <div
        className="h-1.5 rounded-full"
        style={{
          width: "48px",
          background: "rgba(255,255,255,0.06)",
        }}
      >
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${Math.min(pct, 100)}%`,
            background: activityColor(pct),
          }}
        />
      </div>
      <span className="tabular-nums text-[11.5px]" style={{ color: activityColor(pct) }}>
        {pct}%
      </span>
    </div>
  )
}

export default function TeamHubPage() {
  const [data, setData] = useState<ApiResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [filterRole, setFilterRole] = useState<FilterValue>(EMPTY_FILTER)
  const [filterStatus, setFilterStatus] = useState<FilterValue>(EMPTY_FILTER)
  const [tab, setTab] = useState<"members" | "tasks">("members")
  // Deep link: ?show=online opens the members list with only the people online now
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("show") === "online") setFilterStatus({ mode: "include", values: ["online"] })
  }, [])

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch("/api/team-hub")
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed")
      setData(json)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])
  useLiveReload(() => fetchData(true))

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const connected = data && "connected" in data && data.connected === true
  const teamData = connected ? (data as TeamData) : null

  const members = teamData?.members || []
  const tasks = teamData?.tasks || []
  const projects = teamData?.projects || []

  const roles = Array.from(new Set(members.map((m) => m.role)))
  const statuses = ["online", "offline"]

  const filteredMembers = members.filter((m) => {
    if (!passes(filterRole, m.role)) return false
    if (filterStatus !== EMPTY_FILTER) {
      const isOnline = m.online ? "online" : "offline"
      if (!passes(filterStatus, isOnline)) return false
    }
    return true
  })

  // one place: "only online" is the Status filter above the members list; the tiles are numbers only (owner, 17 Dec 2026)

  const projectMap = new Map(projects.map((p) => [p.id, p.name]))

  return (
    <PageShell
      title="Team Hub"
      breadcrumb="Team Hub"
      description={
        teamData
          ? `${teamData.org_name}: who is working, how many hours, and their tasks (from Hubstaff).`
          : "Who is working, how many hours, and their tasks (from Hubstaff)."
      }
      stats={[
        // No "Team members" tile: the Members tab shows that count (owner, 17 Dec 2026)
        {
          label: "Online now",
          value: teamData ? String(teamData.stats.online_now) : "—",
          sub: teamData ? `of ${teamData.stats.total_members} team members` : undefined,
        },
        {
          label: "Hours today",
          value: teamData ? teamData.stats.total_hours_today : "—",
        },
        {
          label: "Hours this week",
          value: teamData?.stats.total_hours_week ?? "—",
          sub: teamData ? `from ${dayName(teamData.pay.current.start)}, pay on ${dayName(teamData.pay.current.payDay)}` : undefined,
        },
        // Paid every Saturday for the Saturday-to-Friday week before it (owner, 19 Dec 2026)
        {
          label: teamData ? `To pay ${dayName(teamData.pay.last.payDay)}` : "To pay",
          value: teamData?.stats.total_hours_pay ?? "—",
          sub: teamData ? weekName(teamData.pay.last) : undefined,
        },
      ]}
      actions={
        <Button onClick={() => fetchData()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      {error && <Notice tone="error">Could not load the team data: {error}</Notice>}
      {loading && !data && <Loading>Loading team data from Hubstaff…</Loading>}

      {/* Not connected state */}
      {!loading && data && !connected && (
        <EmptyState title="Hubstaff not connected">
          <div className="space-y-3">
            <p>
              Add a Hubstaff token to see the team here.
            </p>
            <div
              className="text-left text-[12.5px] p-3 rounded-lg space-y-2"
              style={{ background: "rgba(255,255,255,0.04)" }}
            >
              <div className="font-medium" style={{ color: "var(--text)" }}>
                Setup steps:
              </div>
              <ol className="list-decimal pl-4 space-y-1" style={{ color: "var(--text-muted)" }}>
                <li>Go to <strong>developer.hubstaff.com</strong> → Account → Personal Access Tokens</li>
                <li>Create a token with these permissions (scopes): openid, hubstaff:read, tasks:read</li>
                <li>Add the refresh token to Vercel: <code className="px-1 py-0.5 rounded text-[11.5px]" style={{ background: "rgba(255,255,255,0.06)" }}>HUBSTAFF_REFRESH_TOKEN=your_token</code></li>
                <li>Optional: <code className="px-1 py-0.5 rounded text-[11.5px]" style={{ background: "rgba(255,255,255,0.06)" }}>HUBSTAFF_ORG_ID=your_org_id</code> (found automatically if you leave it out)</li>
                <li>Deploy the dashboard again (Redeploy in Vercel)</li>
              </ol>
            </div>
          </div>
        </EmptyState>
      )}

      {/* Connected: show tabs */}
      {connected && teamData && (
        <>
          {/* Tab switcher */}
          <div id="team-members" />
          <div
            className="flex gap-0.5 p-0.5 rounded-lg w-fit"
            style={{ background: "rgba(255,255,255,0.04)" }}
          >
            {(["members", "tasks"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className="px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors capitalize"
                style={{
                  background: tab === t ? "rgba(255,255,255,0.08)" : "transparent",
                  color: tab === t ? "var(--text)" : "var(--text-dim)",
                }}
              >
                {t === "members" ? `Members (${members.length})` : `Tasks (${tasks.length})`}
              </button>
            ))}
          </div>

          {/* Members tab */}
          {tab === "members" && (
            <>
              <FilterBar
                right={
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                    {filteredMembers.length} members
                  </span>
                }
              >
                <FilterSelect label="Role" options={roles} value={filterRole} onChange={setFilterRole} />
                <FilterSelect label="Status" options={statuses} value={filterStatus} onChange={setFilterStatus} />
              </FilterBar>

              {filteredMembers.length > 0 && (
                <Panel pad={false} className="mb-4">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Member</th>
                        <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Status</th>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Role</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Today</th>
                        <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Activity %</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title={`Since ${dayName(teamData.pay.current.start)}, pay on ${dayName(teamData.pay.current.payDay)}`}>This week</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title={`${weekName(teamData.pay.last)}, pay on ${dayName(teamData.pay.last.payDay)}`}>To pay</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="CommsLayer, last 7 days: median time from a new email (or the AI agent handing it over) to the first reply">First reply</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="CommsLayer, last 7 days: average time from every customer message to the next reply">Avg reply</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Tasks</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Last active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredMembers.map((m) => (
                        <tr key={m.user_id} style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
                          <td className={TD}>
                            <div>
                              <div className="font-medium" style={{ color: "var(--text)" }}>
                                {m.name}
                              </div>
                              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                                {m.timezone}
                              </div>
                            </div>
                          </td>
                          <td className={`${TD} text-center`}>
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{
                                  background: m.online
                                    ? "var(--green, #4ade80)"
                                    : "rgba(255,255,255,0.15)",
                                }}
                              />
                              <span
                                className="text-[11.5px]"
                                style={{
                                  color: m.online ? "var(--green, #4ade80)" : "var(--text-dim)",
                                }}
                              >
                                {m.online ? "Online" : "Offline"}
                              </span>
                            </span>
                          </td>
                          <td className={TD}>
                            <Badge tone="grey">{m.role}</Badge>
                          </td>
                          <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>
                            {m.today_tracked.display}
                          </td>
                          <td className={`${TD}`}>
                            <ActivityBar pct={m.today_activity_pct} />
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                            {m.week_tracked ?? "—"}
                          </td>
                          <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>
                            {m.pay_tracked ?? "—"}
                          </td>
                          <td className={`${TD} text-right`}><ReplyCell r={m.replies} k="first" /></td>
                          <td className={`${TD} text-right`}><ReplyCell r={m.replies} k="avg" /></td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                            {m.active_tasks > 0 ? m.active_tasks : "—"}
                          </td>
                          <td className={`${TD} text-right text-[11.5px]`} style={{ color: "var(--text-dim)" }}>
                            {fmtTime(m.last_active)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              )}

              {filteredMembers.length === 0 && members.length > 0 && (
                <EmptyState title="Nobody matches these filters">Clear the filters to see the whole team.</EmptyState>
              )}

              {/* Activity summary */}
              {members.length > 0 && (
                <Panel title="Activity overview" className="mb-4">
                  {/* Online / total and hours today are in the tiles at the top, so not repeated here (owner, 17 Dec 2026) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-std">
                    <div>
                      <div className="text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>Average activity today</div>
                      <div className="text-lg font-semibold tabular-nums" style={{ color: activityColor(teamData.stats.avg_activity_today) }}>
                        {teamData.stats.avg_activity_today}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>Active tasks</div>
                      <div className="text-lg font-semibold tabular-nums" style={{ color: "var(--text)" }}>
                        {teamData.stats.active_tasks}
                      </div>
                    </div>
                  </div>
                </Panel>
              )}
            </>
          )}

          {/* Tasks tab */}
          {tab === "tasks" && (
            <>
              {tasks.length > 0 ? (
                <Panel pad={false} className="mb-4">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Task</th>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Project</th>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Assigned to</th>
                        <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Status</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tasks.map((t) => {
                        const assignees = t.assignee_ids
                          .map((id) => members.find((m) => m.user_id === id)?.name || `#${id}`)
                          .join(", ")
                        return (
                          <tr key={t.id} style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
                            <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>
                              <div className="max-w-[300px] truncate">{t.summary}</div>
                            </td>
                            <td className={TD} style={{ color: "var(--text-muted)" }}>
                              {projectMap.get(t.project_id) || `#${t.project_id}`}
                            </td>
                            <td className={TD} style={{ color: "var(--text-muted)" }}>
                              {assignees || "—"}
                            </td>
                            <td className={`${TD} text-center`}>
                              <Badge tone={t.status === "active" ? "green" : "grey"}>{t.status}</Badge>
                            </td>
                            <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-dim)" }}>
                              {t.due_at
                                ? new Date(t.due_at).toLocaleDateString("en-GB", {
                                    day: "numeric",
                                    month: "short",
                                  })
                                : "—"}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </Panel>
              ) : (
                <EmptyState title="No open tasks">There are no tasks in Hubstaff. Add tasks in Hubstaff and they show up here.</EmptyState>
              )}

              {/* Projects list */}
              {projects.length > 0 && (
                <Panel title="Projects" pad={false} className="mb-4">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                        <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Project</th>
                        <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Status</th>
                        <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Tasks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {projects.map((p) => {
                        const taskCount = tasks.filter((t) => t.project_id === p.id).length
                        return (
                          <tr key={p.id} className="row-hover" style={ROW_BORDER}>
                            <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{p.name}</td>
                            <td className={`${TD} text-center`}>
                              <Badge tone={p.status === "active" ? "green" : "grey"}>{p.status}</Badge>
                            </td>
                            <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                              {taskCount}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </Panel>
              )}
            </>
          )}

          {/* OnlineJobs.ph Timeproof */}
          <TimeproofPanel />

          <More>Data comes from Hubstaff and updates every 5 minutes. A pay week runs from Saturday to Friday and is paid the Saturday after; that Saturday's own hours count for the next week. Activity % = time with mouse or keyboard use ÷ tracked time. First reply and Avg reply come from CommsLayer (last 7 days, today below): first reply = median time from a new email (or the AI agent handing it over) to the first reply; avg reply = average time from every customer message to the next reply. Clock time, so nights and weekends count.</More>
        </>
      )}
    </PageShell>
  )
}
