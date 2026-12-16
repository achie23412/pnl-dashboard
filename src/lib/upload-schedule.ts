// Upload schedule (owner, 16 Dec 2026): which product idea should go live on which day (see api/upload-schedule).
import { getServiceClient } from "@/lib/supabase"

export const SCHEDULE_KV = "upload-schedule"
export type ScheduleItem = { store: string; opp_id: number; title: string; date: string; planned_at: string }

export async function loadSchedule(): Promise<ScheduleItem[]> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", SCHEDULE_KV).maybeSingle()
  return ((data?.result as { items?: ScheduleItem[] } | null)?.items || []) as ScheduleItem[]
}
