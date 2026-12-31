import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import {
  fetchOrganizations,
  fetchMembers,
  fetchDailyActivities,
  fetchLastActivities,
  fetchTasks,
  fetchProjects,
  isHiddenMember,
} from "@/lib/hubstaff"
import { cl, commslayerTokens } from "@/lib/commslayer"
import { payWeeks, type PayWeek } from "@/lib/pay-week"

// CommsLayer reply times per team member (owner, 18 Dec 2026: "Wat is de response time en avg response time?"). The
// agents report (reports:read): first response = median time from a new conversation (or the AI agent handing it over)
// to the agent's first reply; avg response = mean time from each customer message to the agent's next reply. Calendar
// time (nights and weekends count), CommsLayer's account clock is UTC, same days as Hubstaff here.
// Hubstaff user → CommsLayer agent: Angel = agent 20644 "Customer Support Team" (read 18 Dec 2026; the two logins use
// different emails). Override with CS_AGENT_MAP="<hubstaff id>:<commslayer agent id>,…".
const CS_AGENT_MAP: Record<number, number> = Object.fromEntries(
  (process.env.CS_AGENT_MAP || "4703936:20644").split(",").map((x) => x.split(":").map((n) => Number(n.trim()))).filter(([a, b]) => a && b).map(([a, b]) => [a, b]),
)
export type ReplyTimes = { first: number | null; avg: number | null; replied: number }
type AgentRow = { agent_id: number | string; first_response_time?: number; avg_response_time?: number; tickets_replied?: number }
function agentRows(x: unknown): AgentRow[] {
  if (Array.isArray(x)) return x.some((r) => r && typeof r === "object" && "agent_id" in r) ? (x as AgentRow[]) : x.flatMap(agentRows)
  if (x && typeof x === "object") return Object.values(x as Record<string, unknown>).flatMap(agentRows)
  return []
}
const csCache = new Map<string, { at: number; v: Map<number, ReplyTimes> | null }>()
async function replyTimes(from: string, to: string): Promise<Map<number, ReplyTimes> | null> {
  const key = `${from}|${to}`
  const hit = csCache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v
  const out = new Map<number, ReplyTimes>()
  let ok = false
  for (const { token } of commslayerTokens()) {
    try {
      const rep = await cl<unknown>(token, "/reports/agents", { from_date: from, to_date: to })
      ok = true
      for (const a of agentRows(rep)) {
        const id = Number(a.agent_id)
        if (!id) continue
        // 0 = no replies in the period, not "0 seconds"
        out.set(id, { first: a.first_response_time ? Math.round(a.first_response_time) : null, avg: a.avg_response_time ? Math.round(a.avg_response_time) : null, replied: a.tickets_replied || 0 })
      }
    } catch { /* report still being made, or no token: shown as missing */ }
  }
  const v = ok ? out : null
  csCache.set(key, { at: Date.now(), v })
  return v
}

function day(offset: number) {
  return new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
}

// Pay weeks follow the owner's calendar (he pays on Saturday, his time)
const amsterdamToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())

function fmtSeconds(s: number) {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return { hours: h, minutes: m, display: `${h}h ${m}m` }
}

interface MemberRow {
  user_id: number
  name: string
  email: string
  role: string
  timezone: string
  online: boolean
  last_active: string | null
  today_tracked: { hours: number; minutes: number; display: string }
  today_activity_pct: number
  // Pay weeks, Saturday to Friday (lib/pay-week.ts); null = Hubstaff didn't answer, never shown as 0 hours
  week_tracked: string | null
  pay_tracked: string | null
  active_tasks: number
  // CommsLayer reply times (seconds); null = not linked to a CommsLayer agent or the report didn't load
  replies: { today: ReplyTimes | null; week: ReplyTimes | null } | null
}

interface TeamHubData {
  connected: true
  org_name: string
  members: MemberRow[]
  projects: { id: number; name: string; status: string }[]
  tasks: {
    id: number
    summary: string
    status: string
    assignee_ids: number[]
    due_at: string | null
    project_id: number
  }[]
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

async function buildTeamHub(): Promise<TeamHubData | { connected: false; reason: string }> {
  if (!process.env.HUBSTAFF_REFRESH_TOKEN) {
    return { connected: false, reason: "HUBSTAFF_REFRESH_TOKEN not set" }
  }

  const orgs = await fetchOrganizations()
  if (orgs.length === 0) {
    return { connected: false, reason: "No Hubstaff organizations found" }
  }

  const orgId = process.env.HUBSTAFF_ORG_ID
    ? Number(process.env.HUBSTAFF_ORG_ID)
    : orgs[0].id
  const orgName = orgs.find((o) => o.id === orgId)?.name || `Org #${orgId}`

  const today = day(0)
  const weekStart = day(6) // reply times: last 7 days
  const payToday = amsterdamToday()
  const pay = payWeeks(payToday)

  const [members, lastActivities, dailyToday, dailyPay, tasks, projects, csToday, csWeek] =
    await Promise.all([
      fetchMembers(orgId),
      fetchLastActivities(orgId).catch(() => []),
      fetchDailyActivities(orgId, today, today).catch(() => []),
      fetchDailyActivities(orgId, pay.last.start, payToday).catch(() => null),
      fetchTasks(orgId).catch(() => []),
      fetchProjects(orgId).catch(() => []),
      replyTimes(today, today).catch(() => null),
      replyTimes(weekStart, today).catch(() => null),
    ])

  const lastMap = new Map(lastActivities.map((a) => [a.user_id, a]))

  const todayByUser = new Map<number, { tracked: number; overall: number }>()
  for (const a of dailyToday) {
    // One row per project or task: added up, like the pay week below (31 Dec 2026: only the last row counted)
    const p = todayByUser.get(a.user_id) || { tracked: 0, overall: 0 }
    todayByUser.set(a.user_id, { tracked: p.tracked + a.tracked, overall: p.overall + a.overall })
  }

  const secondsIn = (w: PayWeek, userId: number) =>
    (dailyPay || []).reduce((s, a) => s + (a.user_id === userId && a.date >= w.start && a.date <= w.end ? a.tracked : 0), 0)

  // Former team members still in Hubstaff are left out (src/lib/hubstaff.ts)
  const hiddenIds = new Set(members.filter((m) => isHiddenMember(m.user?.name)).map((m) => m.user_id))
  const visibleTasks = tasks.filter((t) => !t.assignee_ids.length || t.assignee_ids.some((id) => !hiddenIds.has(id)))

  const tasksByUser = new Map<number, number>()
  for (const t of visibleTasks) {
    for (const uid of t.assignee_ids) {
      tasksByUser.set(uid, (tasksByUser.get(uid) || 0) + 1)
    }
  }

  const rows: MemberRow[] = members
    .filter((m) => m.membership_status === "active" && !hiddenIds.has(m.user_id))
    .map((m) => {
      const last = lastMap.get(m.user_id)
      const todayData = todayByUser.get(m.user_id) || { tracked: 0, overall: 0 }
      const activityPctToday =
        todayData.tracked > 0
          ? Math.round((todayData.overall / todayData.tracked) * 100)
          : 0

      return {
        user_id: m.user_id,
        name: m.user?.name || `User #${m.user_id}`,
        email: m.user?.email || "",
        role: m.membership_role,
        timezone: m.user?.time_zone || "",
        online: last?.online ?? false,
        last_active: last?.last_activity_at || m.last_client_activity || null,
        today_tracked: fmtSeconds(todayData.tracked),
        today_activity_pct: activityPctToday,
        week_tracked: dailyPay && fmtSeconds(secondsIn(pay.current, m.user_id)).display,
        pay_tracked: dailyPay && fmtSeconds(secondsIn(pay.last, m.user_id)).display,
        active_tasks: tasksByUser.get(m.user_id) || 0,
        replies: CS_AGENT_MAP[m.user_id]
          ? { today: csToday?.get(CS_AGENT_MAP[m.user_id]) || null, week: csWeek?.get(CS_AGENT_MAP[m.user_id]) || null }
          : null,
      }
    })
    .sort((a, b) => (a.online === b.online ? 0 : a.online ? -1 : 1))

  const totalTrackedToday = rows.reduce(
    (a, m) => a + m.today_tracked.hours * 3600 + m.today_tracked.minutes * 60,
    0
  )
  const totalIn = (w: PayWeek) => dailyPay && fmtSeconds(rows.reduce((s, m) => s + secondsIn(w, m.user_id), 0)).display
  const avgActivity =
    rows.length > 0
      ? Math.round(rows.reduce((a, m) => a + m.today_activity_pct, 0) / rows.length)
      : 0

  return {
    connected: true,
    org_name: orgName,
    members: rows,
    projects: projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
    tasks: visibleTasks.slice(0, 50).map((t) => ({
      id: t.id,
      summary: t.summary,
      status: t.status,
      assignee_ids: t.assignee_ids,
      due_at: t.due_at,
      project_id: t.project_id,
    })),
    stats: {
      total_members: rows.length,
      online_now: rows.filter((m) => m.online).length,
      total_hours_today: fmtSeconds(totalTrackedToday).display,
      total_hours_week: totalIn(pay.current),
      total_hours_pay: totalIn(pay.last),
      active_tasks: visibleTasks.length,
      avg_activity_today: avgActivity,
    },
    pay,
    generated_at: new Date().toISOString(),
  }
}

const cached = unstable_cache(buildTeamHub, ["team-hub-pay-week"], { revalidate: 300 })

export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const data = url.searchParams.has("fresh") ? await buildTeamHub() : await cached()
    return NextResponse.json(data)
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    )
  }
}
