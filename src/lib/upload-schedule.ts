// Upload schedule (owner, 16 Dec 2026): which product idea should go live on which day (see api/upload-schedule).
import { getServiceClient } from "@/lib/supabase"

export const SCHEDULE_KV = "upload-schedule"
export type ScheduleItem = { store: string; opp_id: number; title: string; date: string; planned_at: string }

export async function loadSchedule(): Promise<ScheduleItem[]> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", SCHEDULE_KV).maybeSingle()
  // Not read = an error, never an empty schedule: the next save then wrote every store's planned days away (audit, 22 Dec 2026)
  if (error) throw new Error(`the planned go-live days couldn't be read: ${error.message}`)
  return ((data?.result as { items?: ScheduleItem[] } | null)?.items || []) as ScheduleItem[]
}
