import { NextRequest, NextResponse } from "next/server"
import { merchantConfigured } from "@/lib/merchant-api"
import { getSettings, syncStore, markSyncError, processQueue, queueProblem, closeDoneDrafts } from "@/lib/gmc-health"
import { watchAllStores } from "@/lib/feed-watch"
import { cronLogged } from "@/lib/cron-health"
import { stepError } from "@/lib/cron-step-error"

// Was 60: the morning run already took 37 seconds and a long queue of waiting changes comes on top, so Vercel could stop
// it halfway through the queue (owner, 2 Jan 2027: "go fix all")
export const maxDuration = 300
export const dynamic = "force-dynamic"

// Daily (07:55 Amsterdam): read GMC issues and price suggestions for the Google stores, then apply queued feed changes
// as far as today's limit allows. After the Price Ladders of 07:45: a long queue took the whole 15% first, so a store's
// ladder steps could wait day after day (31 Dec 2026). The 07:40 check for changes made outside the dashboard stays
// (?sync=only). The GMC Health page shows the week's list from Monday on.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const out: Record<string, unknown> = {}
  // Every hour: find product changes made outside the dashboard (they count toward the 15%) and
  // refresh each product's status (alerts close by themselves once a product is drafted)
  out.watch = await watchAllStores().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  out.done_drafts = await closeDoneDrafts().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  if (merchantConfigured()) {
    const settings = (await getSettings()).filter((s) => s.merchant_id)
    out.sync = await Promise.all(settings.map((s) => syncStore(s).catch(async (e) => {
      const msg = e instanceof Error ? e.message : String(e)
      await markSyncError(s.store, msg)
      return { store: s.store, error: msg }
    })))
  } else {
    out.sync = "GOOGLE_MERCHANT_SA_JSON not set"
  }
  // Extra runs during the day (?sync=only) refresh approvals/disapprovals but never apply feed changes
  if (req.nextUrl.searchParams.get("sync") === "only") return NextResponse.json(out)
  const queue = await processQueue().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  out.queue = queue
  // Changes that failed = a failed run on Automations, with how many. Before, the run counted as good and only the change
  // log knew (owner, 2 Jan 2027). Another step that failed in the same run is still said.
  const failed = "failed" in queue ? queueProblem(queue) : null
  if (failed) { const also = stepError(out); out.error = also ? `${failed} Also: ${also}` : failed }
  return NextResponse.json(out)
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged((req) => (req.nextUrl.searchParams.get("sync") === "only" ? "gmc-sync" : "gmc"), run)
