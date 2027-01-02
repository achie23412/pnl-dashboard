import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { selectAll, setStatus } from "@/lib/opportunity-db"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { checkIdeaLinks, goneReason, type IdeaLink } from "@/lib/opportunity-links"
import { everLive } from "@/lib/launch-step"

// Product Ideas → Product Importer (New listings), one pipeline:
//   POST {ids}: approved ideas go to "Queued" and come back grouped per store with their product links.
//              Product Ideas hands these links to the Product Importer's New listings box.
//   GET:        ideas waiting to be written (per store), the Product Importer stage of every idea (matched on store + product link), and a status sync:
//              draft in Shopify or published → "Ready to publish"; error → "Import failed".
//   Every idea's product link is checked live first (owner, 17 Dec 2026): the first live link is sent; an idea whose
//   every competitor link is gone is not sent and is set to Rejected with the reason.
export const dynamic = "force-dynamic"
export const maxDuration = 120

const norm = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")

type Opp = { id: number; status: string; target_store: string | null; source_url: string | null; evidence?: { url?: string }[] | null }
const urlOf = (o: Opp) => o.source_url || o.evidence?.find((e) => e?.url)?.url || null

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { ids?: number[] } | null
  if (!body?.ids?.length) return NextResponse.json({ error: "ids required" }, { status: 400 })
  const db = getServiceClient()
  const { data, error } = await db.from("opportunities").select("id,status,target_store,source_url,evidence").in("id", body.ids)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const results: { id: number; ok: boolean; error?: string }[] = []
  const byStore: Record<string, { id: number; url: string }[]> = {}
  const ok = ((data || []) as Opp[]).filter((o) => {
    if (!["approved", "failed"].includes(o.status)) { results.push({ id: o.id, ok: false, error: `status is "${o.status}"; approve it first` }); return false }
    if (!o.target_store || !WORKFLOW_STORES.includes(o.target_store)) { results.push({ id: o.id, ok: false, error: "no store chosen" }); return false }
    if (!urlOf(o)) { results.push({ id: o.id, ok: false, error: "no product link" }); return false }
    return true
  })
  const checks = new Map<number, IdeaLink>()
  try { for (const c of await checkIdeaLinks(ok.map((o) => o.id), { budgetMs: 90000 })) checks.set(c.id, c) } catch { /* not checked: the importer checks each link again */ }
  for (const o of ok) {
    const c = checks.get(o.id)
    if (c?.state === "gone") { results.push({ id: o.id, ok: false, error: `Gone: no competitor sells it any more (${goneReason(c.checked)})${c.rejected ? "; set to Rejected" : ""}` }); continue }
    const url = c?.url || urlOf(o)!
    const how = !c ? " (link not checked)" : c.state === "unknown" ? " (link not confirmed: the store didn't answer clearly)" : ""
    try {
      await setStatus(db, o.id, "queued", `Sent to Product Importer (New listings) for ${o.target_store}${how}.`, { source_url: url, last_import_job_id: null }, ["approved", "failed"])
      ;(byStore[o.target_store!] ||= []).push({ id: o.id, url })
      results.push({ id: o.id, ok: true })
    } catch (e) {
      results.push({ id: o.id, ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return NextResponse.json({ results, byStore })
}

const STAGE: Record<string, string> = {
  working: "Writing the listing",
  review: "Ready to check",
  approved: "Approved",
  in_shopify: "Draft in Shopify",
  published: "Published",
  rejected: "Rejected in the importer",
  error: "Error in the importer",
}

export async function GET() {
  const db = getServiceClient()
  // Both lists in full, page by page: a plain read stops at 1,000 rows (audit, 22 Dec 2026)
  let jobRows: { id: number; store: string; source_url: string; status: string; published_at: string | null; notes: string | null }[]
  let opps: (Pick<Opp, "id" | "status" | "target_store" | "source_url"> & { last_import_job_id: number | null })[]
  try {
    ;[jobRows, opps] = await Promise.all([
      selectAll<(typeof jobRows)[number]>(db, "listing_jobs", "id,store,source_url,status,published_at,notes", undefined, "id"),
      selectAll<(typeof opps)[number]>(db, "opportunities", "id,status,target_store,source_url,last_import_job_id", (q) => q.not("source_url", "is", null).in("status", ["queued", "importing", "failed", "imported", "adapting", "ready_for_review", "ready_to_publish"]), "id"),
    ])
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
  // newest job per store + link (oldest first, so the last one stays)
  const jobs = new Map<string, { id: number; status: string; live: boolean }>()
  for (const j of jobRows) jobs.set(`${j.store}|${norm(j.source_url)}`, { id: j.id, status: j.status, live: everLive(j) })
  const links: Record<number, { jobId: number; status: string; label: string; live: boolean }> = {}
  const synced: number[] = []
  // Sent from Product Ideas but no listing written yet: the Product Importer offers to load these
  const waiting: Record<string, { id: number; url: string }[]> = {}
  for (const o of opps) {
    if (!o.target_store) continue
    const j = jobs.get(`${o.target_store}|${norm(o.source_url)}`)
    if (!j) {
      if (o.status === "queued" && !o.last_import_job_id && o.source_url) (waiting[o.target_store] ||= []).push({ id: o.id, url: o.source_url })
      continue
    }
    links[o.id] = { jobId: j.id, status: j.status, label: STAGE[j.status] || j.status, live: j.live }
    // Only ideas sent through the Product Importer (no old import job) follow its status
    if (o.last_import_job_id) continue
    try {
      if ((j.status === "in_shopify" || j.status === "published") && ["queued", "failed"].includes(o.status)) {
        await setStatus(db, o.id, "ready_to_publish", j.status === "published" ? "Published via the Product Importer." : "Draft in Shopify via the Product Importer: publish it there.", {}, ["queued", "failed"])
        synced.push(o.id)
      } else if ((j.status === "error" || j.status === "rejected") && o.status === "queued") {
        await setStatus(db, o.id, "failed", `Product Importer: ${STAGE[j.status]}.`, {}, ["queued"])
        synced.push(o.id)
      } else if (["working", "review", "approved"].includes(j.status) && o.status === "failed") {
        await setStatus(db, o.id, "queued", "Back in the Product Importer.", {}, ["failed"])
        synced.push(o.id)
      }
    } catch { /* status changed meanwhile: next load syncs it */ }
  }
  return NextResponse.json({ links, synced, waiting })
}
