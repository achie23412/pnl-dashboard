import { getServiceClient } from "@/lib/supabase"

const BASE = "https://api.hubstaff.com/v2"
const TOKEN_URL = "https://account.hubstaff.com/access_tokens"

// Made when first used, not when the file loads (a build without the Supabase keys can then still load this file)
const db = () => getServiceClient() // fresh reads (no server cache), same as everywhere else

let cachedAccessToken: string | null = null
let cachedExpiresAt: number = 0

async function getAccessToken(): Promise<string> {
  if (cachedAccessToken && Date.now() < cachedExpiresAt - 60_000) {
    return cachedAccessToken
  }

  const { data: row } = await db()
    .from("hubstaff_auth")
    .select("access_token, refresh_token, expires_at")
    .eq("id", 1)
    .single()

  if (row?.access_token && row.expires_at) {
    const expiresMs = new Date(row.expires_at).getTime()
    if (Date.now() < expiresMs - 60_000) {
      cachedAccessToken = row.access_token
      cachedExpiresAt = expiresMs
      return row.access_token
    }
  }

  const refreshToken =
    row?.refresh_token || process.env.HUBSTAFF_REFRESH_TOKEN
  if (!refreshToken) {
    throw new Error("HUBSTAFF_REFRESH_TOKEN not set and no token in database")
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Hubstaff token exchange failed: ${res.status} ${text}`)
  }

  const json = await res.json()
  const accessToken: string = json.access_token
  const newRefreshToken: string = json.refresh_token
  const expiresIn: number = json.expires_in || 86400
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString()

  await db().from("hubstaff_auth").upsert({
    id: 1,
    access_token: accessToken,
    refresh_token: newRefreshToken,
    expires_at: expiresAt,
    updated_at: new Date().toISOString(),
  })

  cachedAccessToken = accessToken
  cachedExpiresAt = Date.now() + expiresIn * 1000
  return accessToken
}

async function headers() {
  const token = await getAccessToken()
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  }
}

export interface HubstaffMember {
  user_id: number
  membership_role: string
  membership_status: string
  last_client_activity: string | null
  user?: {
    id: number
    name: string
    email: string
    time_zone: string
    status: string
  }
}

export interface HubstaffDailyActivity {
  user_id: number
  date: string
  tracked: number
  keyboard: number
  mouse: number
  overall: number
  manual: number
  idle: number
  billable: number
}

export interface HubstaffLastActivity {
  user_id: number
  last_activity_at: string
  last_project_id: number | null
  last_task_id: number | null
  online: boolean
}

export interface HubstaffTask {
  id: number
  status: string
  project_id: number
  summary: string
  details: string | null
  assignee_ids: number[]
  due_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export interface HubstaffProject {
  id: number
  name: string
  status: string
}

export async function fetchOrganizations(): Promise<{ id: number; name: string }[]> {
  const res = await fetch(`${BASE}/organizations`, { headers: await headers() })
  if (!res.ok) throw new Error(`Hubstaff orgs: ${res.status}`)
  const json = await res.json()
  return json.organizations || []
}

export async function fetchMembers(orgId: number): Promise<HubstaffMember[]> {
  const params = new URLSearchParams({ include: "users", page_limit: "100" })
  const res = await fetch(`${BASE}/organizations/${orgId}/members?${params}`, {
    headers: await headers(),
  })
  if (!res.ok) throw new Error(`Hubstaff members: ${res.status}`)
  const json = await res.json()
  const members: HubstaffMember[] = json.members || []
  const users: Record<number, HubstaffMember["user"]> = {}
  for (const u of json.users || []) {
    users[u.id] = u
  }
  return members.map((m) => ({ ...m, user: users[m.user_id] || m.user }))
}

export async function fetchDailyActivities(
  orgId: number,
  dateStart: string,
  dateStop: string,
  userIds?: number[]
): Promise<HubstaffDailyActivity[]> {
  const params = new URLSearchParams({
    "date[start]": dateStart,
    "date[stop]": dateStop,
  })
  if (userIds?.length) params.set("user_ids", userIds.join(","))
  // Every page: hours are paid from this, so a longer list may never be cut off
  const out: HubstaffDailyActivity[] = []
  for (let page = 0; page < 20; page++) {
    const res = await fetch(
      `${BASE}/organizations/${orgId}/activities/daily?${params}`,
      { headers: await headers() }
    )
    if (!res.ok) throw new Error(`Hubstaff daily: ${res.status}`)
    const json = await res.json()
    out.push(...(json.daily_activities || []))
    const next = json.pagination?.next_page_start_id
    if (!next) return out
    params.set("page_start_id", String(next))
  }
  throw new Error("Hubstaff daily: too many pages")
}

export async function fetchLastActivities(
  orgId: number
): Promise<HubstaffLastActivity[]> {
  const res = await fetch(
    `${BASE}/organizations/${orgId}/activities/last_activities`,
    { headers: await headers() }
  )
  if (!res.ok) throw new Error(`Hubstaff last activities: ${res.status}`)
  const json = await res.json()
  return json.last_activities || []
}

export async function fetchTasks(orgId: number): Promise<HubstaffTask[]> {
  const params = new URLSearchParams({ "status[]": "active", page_limit: "100" })
  const res = await fetch(`${BASE}/organizations/${orgId}/tasks?${params}`, {
    headers: await headers(),
  })
  if (!res.ok) throw new Error(`Hubstaff tasks: ${res.status}`)
  const json = await res.json()
  return json.tasks || []
}

export async function fetchProjects(orgId: number): Promise<HubstaffProject[]> {
  const params = new URLSearchParams({ status: "active" })
  const res = await fetch(`${BASE}/organizations/${orgId}/projects?${params}`, {
    headers: await headers(),
  })
  if (!res.ok) throw new Error(`Hubstaff projects: ${res.status}`)
  const json = await res.json()
  return json.projects || []
}

// People who no longer work for us but are still in the Hubstaff organisation: left out of
// Team Hub (members, totals, tasks, Timeproof comparison). Removing them in Hubstaff itself
// makes this list unnecessary. Owner, 1 Dec 2026.
// Also the owner (Keano; owner, 11 Dec 2026: "remove me from this page"): the Team Hub shows only the team
const HIDDEN_MEMBERS = new Set(["grae penat", "jun carlo balante", "keano soetodirijo"])
export const isHiddenMember = (name: string | null | undefined) => HIDDEN_MEMBERS.has(String(name || "").trim().toLowerCase())
