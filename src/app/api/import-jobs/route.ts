import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { addHistory, setStatus } from "@/lib/opportunity-db"
import { IMPORTABLE, type OppStatus } from "@/lib/opportunity-engine"
import { SHOPIFY_STORES } from "@/lib/constants"
import {
  importToShopify,
  handleFromUrl,
  productIdFromAdminUrl,
  applyPriceRule,
  type PriceRule,
  type SourceProduct,
  type LaunchPrice,
} from "@/lib/shopify-import"
import { near495, launchCompareAt } from "@/lib/sale-cap"
import { loadQuotes, quoteKey, usdRates, priceFromQuote, sourceCurrency } from "@/lib/product-quotes"
import { STORE_CURRENCY } from "@/lib/currency"
import { sourceSizePlan } from "@/lib/source-sizes"
import { seasonHold } from "@/lib/season-hold"

// Launch price (owner, 15 Dec 2026: new products go in right in one go). One price and one compare-at for every
// variant. USAdrop quoted it: 30% COGS (28-32%, ends in 4.95 / 9.95). Not quoted yet: the competitor's lowest variant
// price after the chosen price rule, as the stand-in, ending in 4.95 / 9.95 (never a guessed COGS). Compare-at: the
// competitor's % off rounded to 40/50/60/70%, or none when they show none.
async function launchPrice(store: string, sourceUrl: string, src: SourceProduct, rule: PriceRule): Promise<{ launch: LaunchPrice | null; note: string; unitUsd: number | null }> {
  // Quotes not read = not imported: it went in at the competitor's price, also when USAdrop has no stock (audit, 22 Dec 2026)
  const q = (await loadQuotes()).find((x) => x.id === quoteKey(store, sourceUrl))
  // Not in stock at USAdrop = not listed, the same rule as the Product Importer's draft step (audit, 20 Dec 2026)
  if (q && (q.status === "no_stock" || q.in_stock === false)) throw new Error("USAdrop says this product is not in stock: don't list it")
  const vs = (src.variants || []).filter((v) => Number(v.price) > 0)
  const cheapest = [...vs].sort((a, b) => Number(a.price) - Number(b.price))[0]
  if (!cheapest) return { launch: null, note: "no source price", unitUsd: null }
  const srcP = Number(cheapest.price), srcC = Number(cheapest.compare_at_price) || null
  if (q?.unit_usd && q.unit_usd > 0) {
    const pr = priceFromQuote({ ...q, src_price: srcP, src_compare_at: srcC }, await usdRates())
    if (pr) return { launch: { price: pr.sale, compareAt: pr.compare_at }, note: `price ${pr.sale.toFixed(2)} ${pr.currency} = 30% COGS from USAdrop's quote $${q.unit_usd}${pr.compare_at ? `, compare-at ${pr.compare_at.toFixed(2)} (${pr.off_pct}% off)` : ", no compare-at"}`, unitUsd: q.unit_usd }
  }
  // The competitor's price in our currency (owner, 16 Dec 2026): glphs.com shows DKK, so 409.77 DKK must become ~€55,
  // not €409.77. Unknown currency or no rate = stop (never a guessed price)
  const cur = await sourceCurrency(sourceUrl)
  if (!cur) throw new Error("couldn't read the competitor's currency (meta.json), so no price: not imported")
  const rates = await usdRates()
  const store$ = STORE_CURRENCY[store] || "USD"
  if (!rates.all[cur] || !rates.all[store$]) throw new Error(`no ECB rate for ${cur}, so no price: not imported`)
  const conv = Math.round((applyPriceRule(srcP, rule) / rates.all[cur]) * rates.all[store$] * 100) / 100
  const price = near495(conv) // the nearest 4.95 / 9.95 (owner, 17 Dec 2026)
  const compareAt = launchCompareAt(price, srcP, srcC, quoteKey(store, sourceUrl))
  return { launch: { price, compareAt }, note: `price ${price.toFixed(2)} ${store$} = competitor price ${srcP} ${cur} in ${store$} (${conv.toFixed(2)}), rounded to the nearest 4.95/9.95, stand-in (no USAdrop quote yet; the 30% COGS rule takes over once quoted)${compareAt ? `, compare-at ${compareAt.toFixed(2)}` : ", no compare-at"}`, unitUsd: null }
}
import { fetchSourceJson, linkVariantImages } from "@/lib/variant-images"
import { addToCollections } from "@/lib/listing-workflow"
import { addSizeChart } from "@/lib/size-chart"

export const maxDuration = 120 // the size chart is copied too (audit, 20 Dec 2026: at 60 s a slow import was cut off after the product existed)

// A job stuck in "importing" longer than this may be retried.
const STALE_IMPORTING_MS = 3 * 60 * 1000

type Db = ReturnType<typeof getServiceClient>

interface Job {
  id: number
  opportunity_id: number | null
  source_url: string
  store: string
  status: "queued" | "importing" | "imported" | "failed"
  method: "api" | "kopy"
  shopify_product_id: string | null
  admin_url: string | null
  error: string | null
  attempts: number
  updated_at: string
}

export async function GET() {
  const db = getServiceClient()
  const { data, error } = await db.from("import_jobs").select("*").order("updated_at", { ascending: false }).limit(300)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ jobs: data || [] })
}

function err(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

async function findJob(db: Db, store: string, sourceUrl: string): Promise<Job | null> {
  const { data } = await db.from("import_jobs").select("*").eq("store", store).eq("source_url", sourceUrl).maybeSingle()
  return (data as Job) || null
}

function snapshot(p: SourceProduct) {
  return {
    title: p.title,
    handle: p.handle,
    product_type: p.product_type || null,
    body_text: (p.body_html || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 4000),
    options: (p.options || []).map((o) => ({ name: o.name, values: o.values })),
    variant_count: (p.variants || []).length,
    image_count: (p.images || []).length,
    first_image: p.images?.[0]?.src || null,
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    action?: "queue" | "run" | "manual"
    opportunity_ids?: number[]
    job_id?: number
    opportunity_id?: number
    source_url?: string
    store?: string
    product?: SourceProduct
    price_rule?: PriceRule
    season_ok?: boolean
    admin_url?: string
  } | null
  if (!body?.action) return err("action required")
  const db = getServiceClient()

  // ------------------------------------------------------------ queue
  // Approved opportunities -> one queued job each (store + source URL unique).
  if (body.action === "queue") {
    if (!body.opportunity_ids?.length) return err("opportunity_ids required")
    const { data: opps, error } = await db.from("opportunities").select("*").in("id", body.opportunity_ids)
    if (error) return err(error.message, 500)
    const results: { id: number; ok: boolean; job_id?: number; error?: string }[] = []
    for (const o of opps || []) {
      if (!["approved", "failed"].includes(o.status)) {
        results.push({ id: o.id, ok: false, error: `status is "${o.status}"; only approved products can be sent to the importer` })
        continue
      }
      if (!o.target_store || !SHOPIFY_STORES[o.target_store]) {
        results.push({ id: o.id, ok: false, error: "no valid store chosen" })
        continue
      }
      const sourceUrl: string | undefined = o.source_url || o.evidence?.[0]?.url
      if (!sourceUrl) {
        results.push({ id: o.id, ok: false, error: "no source URL" })
        continue
      }
      let job = await findJob(db, o.target_store, sourceUrl)
      if (job?.status === "imported") {
        // Already in the store: link instead of importing twice.
        await db.from("import_jobs").update({ opportunity_id: o.id }).eq("id", job.id)
        await setStatus(db, o.id, "imported", `Already imported earlier (job ${job.id}); linked.`, { last_import_job_id: job.id }, ["approved", "failed"])
        results.push({ id: o.id, ok: true, job_id: job.id })
        continue
      }
      if (job) {
        const { error: upErr } = await db.from("import_jobs").update({ status: "queued", opportunity_id: o.id, error: null, updated_at: new Date().toISOString() }).eq("id", job.id)
        if (upErr) {
          results.push({ id: o.id, ok: false, error: upErr.message })
          continue
        }
      } else {
        const { data: created, error: insErr } = await db
          .from("import_jobs")
          .insert({ opportunity_id: o.id, source_url: sourceUrl, store: o.target_store, status: "queued" })
          .select("*")
          .single()
        if (insErr) {
          results.push({ id: o.id, ok: false, error: insErr.message })
          continue
        }
        job = created as Job
      }
      await setStatus(db, o.id, "queued", `Queued for import into ${o.target_store} (job ${job!.id}).`, { last_import_job_id: job!.id, source_url: sourceUrl }, ["approved", "failed"])
      results.push({ id: o.id, ok: true, job_id: job!.id })
    }
    return NextResponse.json({ results })
  }

  // ------------------------------------------------------------ run (Kopy-style API import)
  if (body.action === "run") {
    if (!body.product) return err("product (the source product JSON) required")
    let job: Job | null = null
    if (body.job_id) {
      const { data } = await db.from("import_jobs").select("*").eq("id", body.job_id).single()
      job = (data as Job) || null
      if (!job) return err("Job not found", 404)
    } else {
      // Manual import from the importer page (you typed the URL yourself).
      if (!body.source_url || !body.store) return err("source_url and store required")
      if (!SHOPIFY_STORES[body.store]) return err(`Unknown store "${body.store}"`)
      job = await findJob(db, body.store, body.source_url)
      if (!job) {
        const { data, error } = await db.from("import_jobs").insert({ source_url: body.source_url, store: body.store, status: "queued" }).select("*").single()
        if (error) return err(error.code === "23505" ? "This product is already being imported into this store" : error.message, 409)
        job = data as Job
      }
    }
    if (job.status === "imported") return NextResponse.json({ job, already_imported: true })
    if (job.status === "importing" && Date.now() - new Date(job.updated_at).getTime() < STALE_IMPORTING_MS) {
      return err("Import already running for this product; wait a moment", 409)
    }
    // Only explicitly approved opportunities may be imported.
    if (job.opportunity_id) {
      const { data: opp } = await db.from("opportunities").select("id,status").eq("id", job.opportunity_id).single()
      if (!opp || !IMPORTABLE.includes(opp.status as OppStatus)) {
        return err(`Opportunity is "${opp?.status}"; approve it before importing`, 403)
      }
    }
    const expectHandle = handleFromUrl(job.source_url)
    if (!expectHandle || body.product.handle !== expectHandle) {
      return err(`Product data doesn't match the source URL (expected handle "${expectHandle}")`)
    }
    const rule: PriceRule = body.price_rule || { type: "keep" }
    // Out of season = not imported, unless the owner says so (Import anyway). Before the claim: the job stays as it was
    const hold = body.season_ok === true ? null : await seasonHold(req, job.store, body.product.title)
    if (hold) return NextResponse.json({ error: hold.text, season_hold: true, season_unread: hold.unread }, { status: 409 })

    // Claim the job (guards against double clicks).
    const claimed = await db
      .from("import_jobs")
      .update({ status: "importing", attempts: job.attempts + 1, method: "api", error: null, source_snapshot: snapshot(body.product), updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .eq("updated_at", job.updated_at)
      .select("id")
    if (!claimed.data?.length) return err("Job changed meanwhile; refresh and try again", 409)
    if (job.opportunity_id) {
      await db.from("opportunities").update({ status: "importing", last_import_job_id: job.id, updated_at: new Date().toISOString() }).eq("id", job.opportunity_id)
      await addHistory(db, job.opportunity_id, null, "importing", `Import started (job ${job.id}, attempt ${job.attempts + 1}).`)
    }

    try {
      const tags = ["dashboard-import", ...(job.opportunity_id ? [`opportunity-${job.opportunity_id}`] : [])]
      const lp = await launchPrice(job.store, job.source_url, body.product, rule)
      // Shoe numbers in the store's own country; not sure which country the source's numbers are = not imported, never
      // a guess (owner, 19 Dec 2026: UK 5 went into Helen Downey as AU 5)
      const about = [body.product.product_type, ...([] as string[]).concat(body.product.tags || [])].join(" ")
      const plan = await sourceSizePlan(job.store, [body.product.title], body.product.options, { url: job.source_url, about })
      if (plan && "unsure" in plan) throw new Error(`Sizes ${plan.unsure}. Not imported: use the same product at another store`)
      const res = await importToShopify(job.store, body.product, rule, tags, lp.launch, plan?.map)
      // Quoted: the quote becomes this product's USAdrop price, so COGS is right from the first order
      if (!res.existed && lp.unitUsd) await db.from("usadrop_prices").upsert({ store: job.store, product_id: res.productId, title: body.product.title, price_usd: lp.unitUsd, updated_at: new Date().toISOString(), updated_by: "import-quote" }, { onConflict: "store,product_id" }).then(() => null, () => null)
      // Give each colour its own photo, like the source (the theme's photo swatches need it). Never fails the import.
      // The right collections at once (owner, 17 Dec 2026): gender + category, read back. Never fails the import.
      // The competitor's size chart too, as the Product Importer's drafts get it (audit, 20 Dec 2026). Never fails the import.
      let cols = ""
      let chart = ""
      if (!res.existed) {
        await fetchSourceJson(job.source_url)
          .then((src) => linkVariantImages(job.store, res.productId, src))
          .catch(() => null)
        const gid = `gid://shopify/Product/${res.productId}`
        const srcTags = Array.isArray(body.product.tags) ? body.product.tags : String(body.product.tags || "").split(",").map((t: string) => t.trim()).filter(Boolean)
        ;[cols, chart] = await Promise.all([
          addToCollections(job.store, gid, { title: body.product.title, productType: body.product.product_type || "", tags: srcTags }),
          addSizeChart(job.store, gid, job.source_url).catch((e) => `no size chart: ${e instanceof Error ? e.message : String(e)}`),
        ])
      }
      const { data: done } = await db
        .from("import_jobs")
        .update({ status: "imported", shopify_product_id: res.productId, admin_url: res.adminUrl, error: null, updated_at: new Date().toISOString() })
        .eq("id", job.id)
        .select("*")
        .single()
      if (job.opportunity_id) {
        await db.from("opportunities").update({ status: "imported", updated_at: new Date().toISOString() }).eq("id", job.opportunity_id)
        await addHistory(db, job.opportunity_id, "importing", "imported", res.existed ? `Product already existed in ${job.store} (same handle); linked ${res.productId}, nothing duplicated.` : `Imported as DRAFT into ${job.store}: ${res.productId} · ${lp.note}${cols ? ` · ${cols}` : ""}${chart ? ` · ${chart}` : ""}.`)
      }
      return NextResponse.json({ job: done, existed: res.existed })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      await db.from("import_jobs").update({ status: "failed", error: message, updated_at: new Date().toISOString() }).eq("id", job.id)
      if (job.opportunity_id) {
        await db.from("opportunities").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", job.opportunity_id)
        await addHistory(db, job.opportunity_id, "importing", "failed", `Import failed: ${message}`)
      }
      return err(message, 502)
    }
  }

  // ------------------------------------------------------------ manual (imported in the Kopy app)
  if (body.action === "manual") {
    if (!body.admin_url) return err("admin_url (the product's Shopify admin link) required")
    const productId = productIdFromAdminUrl(body.admin_url)
    if (!productId) return err("That doesn't look like a Shopify product admin link (…/products/<id>)")
    let job: Job | null = null
    if (body.job_id) {
      const { data } = await db.from("import_jobs").select("*").eq("id", body.job_id).single()
      job = (data as Job) || null
    }
    if (!job) return err("Job not found; queue the product first", 404)
    if (job.opportunity_id) {
      const { data: opp } = await db.from("opportunities").select("status").eq("id", job.opportunity_id).single()
      if (!opp || !["queued", "failed", "importing", "approved"].includes(opp.status)) {
        return err(`Opportunity is "${opp?.status}"; only approved/queued products can be marked imported`, 403)
      }
    }
    const { data: done, error } = await db
      .from("import_jobs")
      .update({ status: "imported", method: "kopy", shopify_product_id: productId, admin_url: body.admin_url, error: null, updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .select("*")
      .single()
    if (error) return err(error.message, 500)
    if (job.opportunity_id) {
      await db.from("opportunities").update({ status: "imported", last_import_job_id: job.id, updated_at: new Date().toISOString() }).eq("id", job.opportunity_id)
      await addHistory(db, job.opportunity_id, null, "imported", `Marked imported via Kopy: product ${productId}. Check it is a DRAFT in Shopify.`)
    }
    return NextResponse.json({ job: done })
  }

  return err("Unknown action")
}
