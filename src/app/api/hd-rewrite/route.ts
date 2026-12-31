import { NextRequest, NextResponse } from "next/server"
import Anthropic from "@anthropic-ai/sdk"
import { askSonnet } from "@/lib/claude-limit"
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { checkListing } from "@/lib/gmc-check"
import { parseListing, type GeneratedListing, type SourceProduct } from "@/lib/listing-workflow"

export const maxDuration = 60
export const dynamic = "force-dynamic"

const API_VERSION = "2026-10"
const MODEL = "claude-sonnet-5-5"
const BATCH_SIZE = 3

const AU_REWRITE_PROMPT = `You are rewriting a product listing for Helen Downey, an Australian online fashion store that ships to Australia only. Rewrite the listing in Australian English using search terms Australians actually type into Google.

## AUSTRALIAN ENGLISH RULES
- Spelling: colour, favourite, grey, centre, fibre, metres, organisation, catalogue, jewellery, pyjamas, aluminium
- Vocabulary: jumper (not sweater), trousers (acceptable, but "pants" is also widely used in AU), singlet (not tank top/vest), thongs (not flip-flops), runners/sneakers (not trainers), bathers/swimmers (not swimsuit), beanie (not knit cap), tracksuit pants/trackies (not sweatpants), skivvy (not turtleneck in casual contexts), capsule wardrobe, resort wear
- Season awareness: Australia is in the Southern Hemisphere. November–February = summer, March–May = autumn, June–August = winter, September–October = spring. Write seasonal references for the CURRENT Australian season or the product's natural season.
- Currency: AUD, prices in dollars. No currency mentions in listings.
- Size references: AU sizing follows UK sizing for women's clothing (AU 6 = US 2, AU 8 = US 4, AU 10 = US 6, etc.). Men's also follows UK. For letter sizes (S/M/L/XL), no conversion needed. When mentioning fit, reference centimetres not inches.

## MATERIALS RULE
Include materials and fabrics in the title AND description when available from the source product. If the source mentions cotton, linen, polyester, wool, cashmere, silk, denim, leather, suede, satin, chiffon, etc., keep them. Do NOT invent materials not in the source.

## GMC SEO FORMAT (keep exactly this structure)
Title: ~70–100 characters. Gender + Style/Category + Material (if known) + Product Type – Key Attribute + Occasion
- Use ONE en dash (–) to separate main identity from secondary attributes
- No colour or size in the title
- No promotional claims, no ALL CAPS, no keyword stuffing
- Front-load the strongest search keywords Australians use

Description: Exactly 5 factual sentences.
- Sentence 1: Primary AU search term + main physical characteristics
- Sentence 2: Pattern, shape, length, neckline, sleeves or most prominent visual attribute
- Sentence 3: Additional physical details (tiers, pleats, buttons, pockets, closures, trim)
- Sentence 4: Occasion or use-case terms natural to Australian shoppers
- Sentence 5: One more useful detail not yet covered
- Use Australian English throughout. Do NOT guess materials, measurements or performance claims.

Key Features: Exactly 3, formatted as: Attribute: Description

File Names: 20 SEO filenames (lowercase, hyphens, numbered 01–20). Use Australian search terms in the filenames.

## REQUIRED OUTPUT FORMAT
Return ONLY the listing in this exact format, no reasoning or commentary:

Title: [title]

Description: [5 sentences as one paragraph]

Key Features:
[Attribute]: [Description]
[Attribute]: [Description]
[Attribute]: [Description]

File Names:
[seo-filename]-01
[seo-filename]-02
...through...
[seo-filename]-20`

async function shopify(query: string, variables: Record<string, unknown>) {
  const cfg = SHOPIFY_STORES["Helen Downey"]
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error("No Shopify token for Helen Downey")
  const res = await fetch(`https://${cfg.domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json()
  if (!res.ok || json.errors) throw new Error(`Shopify ${res.status}: ${JSON.stringify(json.errors || json).slice(0, 300)}`)
  return json.data
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

function buildDescHtml(after: GeneratedListing): string {
  return (
    `<p>${esc(after.description)}</p>` +
    (after.features.length ? `<ul>${after.features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "")
  )
}

async function rewriteListing(before: SourceProduct, currentAfter: GeneratedListing): Promise<GeneratedListing> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
  const client = new Anthropic()

  const materialHints: string[] = []
  const srcText = `${before.title} ${before.description} ${before.bodyHtml}`.toLowerCase()
  const fabrics = ["cotton", "linen", "polyester", "wool", "cashmere", "silk", "denim", "leather", "suede", "satin", "chiffon", "nylon", "viscose", "rayon", "spandex", "elastane", "acrylic", "velvet", "corduroy", "tweed", "fleece", "knit", "mesh", "organza", "tulle", "faux leather", "faux suede", "faux fur", "sherpa", "shearling"]
  for (const f of fabrics) {
    if (srcText.includes(f)) materialHints.push(f)
  }

  const text = [
    `Current listing to rewrite for the Australian market:`,
    `Title: ${currentAfter.title}`,
    `Description: ${currentAfter.description}`,
    `Key Features:\n${currentAfter.features.join("\n")}`,
    `File Names:\n${currentAfter.fileNames.slice(0, 5).join("\n")}\n...through...\n${currentAfter.fileNames.slice(-1)[0]}`,
    ``,
    `Source product details:`,
    `Original title: ${before.title}`,
    before.description ? `Original description: ${before.description.slice(0, 1000)}` : "",
    before.productType ? `Product type: ${before.productType}` : "",
    before.options.length ? `Options: ${before.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" | ")}` : "",
    materialHints.length ? `Known materials/fabrics: ${materialHints.join(", ")}` : "",
  ].filter(Boolean).join("\n")

  const params = {
    model: MODEL,
    max_tokens: 2000,
    system: AU_REWRITE_PROMPT,
    output_config: { effort: "low" },
    messages: [{ role: "user" as const, content: text }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming

  const response = await askSonnet(client, params)
  const raw = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
  return parseListing(raw)
}

type Job = {
  id: number
  store: string
  status: string
  before: SourceProduct
  after: GeneratedListing
  price: number | null
  shopify_product_id: string | null
  gmc: unknown
}

// GET: returns count and sample of HD jobs
export async function GET() {
  const db = getServiceClient()
  const { data, error } = await db
    .from("listing_jobs")
    .select("id, store, status, shopify_product_id")
    .eq("store", "Helen Downey")
    .eq("status", "in_shopify")
    .order("id", { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ total: data?.length || 0, ids: (data || []).map((j) => j.id) })
}

// POST { offset?: number, limit?: number, dryRun?: boolean }
// Rewrites a batch of HD listings in AU English and syncs to Shopify
export async function POST(req: NextRequest) {
  const body = await req.json()
  const offset = body.offset ?? 0
  const limit = Math.min(body.limit ?? BATCH_SIZE, 20)
  const dryRun = body.dryRun ?? false

  const db = getServiceClient()
  const { data: jobs, error } = await db
    .from("listing_jobs")
    .select("*")
    .eq("store", "Helen Downey")
    .eq("status", "in_shopify")
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!jobs?.length) return NextResponse.json({ done: true, processed: 0 })

  const results: { id: number; title: string; ok: boolean; error?: string }[] = []
  const now = new Date().toISOString()

  for (const raw of jobs) {
    const j = raw as unknown as Job
    if (!j.before || !j.after || !j.shopify_product_id) {
      results.push({ id: j.id, title: "", ok: false, error: "Missing before/after/shopify_product_id" })
      continue
    }

    try {
      const newAfter = await rewriteListing(j.before, j.after)

      if (!newAfter.title || !newAfter.description || newAfter.features.length < 1) {
        results.push({ id: j.id, title: j.after.title, ok: false, error: "AI returned incomplete listing" })
        continue
      }

      const gmc = checkListing(
        { ...newAfter, price: j.price, images: j.before.images, variants: j.before.variants },
        `${j.before.title} ${j.before.description} ${j.before.productType} ${j.before.tags.join(" ")}`,
      )

      if (dryRun) {
        results.push({ id: j.id, title: newAfter.title, ok: true })
        continue
      }

      // Update listing_jobs (keep status "in_shopify")
      await db
        .from("listing_jobs")
        .update({ after: newAfter, gmc, updated_at: now })
        .eq("id", j.id)

      // Update Shopify product
      const descriptionHtml = buildDescHtml(newAfter)
      const upd = await shopify(
        `mutation($product: ProductUpdateInput!) {
          productUpdate(product: $product) {
            product { id title }
            userErrors { field message }
          }
        }`,
        { product: { id: j.shopify_product_id, title: newAfter.title, descriptionHtml } },
      )
      if (upd.productUpdate.userErrors?.length) {
        const msg = upd.productUpdate.userErrors.map((e: { message: string }) => e.message).join("; ")
        results.push({ id: j.id, title: newAfter.title, ok: false, error: `Shopify: ${msg}` })
        continue
      }

      results.push({ id: j.id, title: newAfter.title, ok: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      results.push({ id: j.id, title: j.after.title, ok: false, error: msg })
    }
  }

  return NextResponse.json({
    done: (jobs?.length || 0) < limit,
    processed: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    nextOffset: offset + limit,
    results,
  })
}
