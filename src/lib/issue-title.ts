// The new product title for a "Material / quality" issue from USAdrop: no material in it (owner, 23 Dec 2026). Server only.
// Claude writes it with the owner's listing prompt (listing-sop.ts, word for word) from our own product page and photo.
// Nothing made up: a word that isn't on our page, a colour or a material = one more try, then only the material words
// are taken out. Keano sees it, can change it, and only Approve writes it to Shopify (issue-fix-apply.ts).
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { LISTING_SOP_PROMPT } from "./listing-sop"
import { LISTING_MODEL, parseListing } from "./listing-workflow"
import { ideaProblems, materialNames, materialsIn, withoutMaterials } from "./title-materials"
import type { SupplierIssue } from "./supplier-issues"

// by: "claude" = written new; "words" = only the material words taken out (why = the reason Claude's title isn't used)
export type TitleIdea = { current: string; idea: string; by: "claude" | "words" | "none"; why: string | null; description: string[] }
type Page = { title: string; descriptionHtml: string; productType: string; options: { name: string; values: string[] }[]; featuredMedia: { preview: { image: { url: string } | null } | null } | null }

const plain = (html: string) => (html || "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim()

async function write(p: Page, store: string): Promise<string | null> {
  const text = plain(p.descriptionHtml)
  const colours = p.options.filter((o) => /^(colou?rs?)$/i.test(o.name.trim())).flatMap((o) => o.values)
  const page = { title: p.title, text: `${text} ${p.productType}`, colours }
  const client = new Anthropic()
  const ask = [
    "Product information (our own product page):",
    `Title: ${p.title}`,
    `Description: ${text.slice(0, 4000)}`,
    p.productType ? `Product type: ${p.productType}` : "",
    `Options: ${p.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" | ")}`,
    `Target store: ${store}`,
    `Extra notes from the store owner: the supplier ships this product in another material than our page says. Write a new title that names no material or fabric at all, also not as a look, effect, lining or blend (now it names: ${materialsIn(p.title).join(", ")}). Keep the gender and the product type. Use only attributes that are written in the product information above.`,
    "The photo of the product is attached. Only the title changes: return only the \"Title:\" line.",
  ].filter(Boolean).join("\n")
  const image = p.featuredMedia?.preview?.image?.url
  let best: string | null = null, again = ""
  for (let i = 0; i < 2; i++) {
    const res = await client.messages.create({
      model: LISTING_MODEL,
      max_tokens: 2000,
      system: LISTING_SOP_PROMPT,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: [...(image ? [{ type: "image", source: { type: "url", url: image } }] : []), { type: "text", text: ask + again }] }],
    } as unknown as Anthropic.MessageCreateParamsNonStreaming)
    if ((res.stop_reason as string) === "refusal") return best
    const title = parseListing(res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")).title.replace(/\s+/g, " ").trim()
    const { hard, soft } = ideaProblems(title, page)
    if (!hard.length) best = title
    if (!hard.length && !soft.length) return title
    again = `\n\nYour previous title: ${title || "(none)"}\nA check found these problems. Fix every one of them:\n${[...hard, ...soft].map((x) => `- ${x}`).join("\n")}`
  }
  return best
}

export async function titleIdea(it: SupplierIssue): Promise<TitleIdea> {
  if (!it.product_id) throw new Error("the issue has no Shopify product linked")
  const d = await gql(it.store, `query($id: ID!) { product(id: $id) { title descriptionHtml productType options { name values } featuredMedia { preview { image { url } } } } }`, { id: `gid://shopify/Product/${it.product_id}` })
  if (!d.product) throw new Error("product not found in Shopify (deleted?)")
  const p = d.product as Page
  const base = { current: p.title, description: materialNames(plain(p.descriptionHtml)) }
  if (!materialsIn(p.title).length) return { ...base, idea: "", by: "none", why: null }
  // Written once per title: the page asks again on every visit
  const db = getServiceClient(), key = `issue-title:${it.store}:${it.product_id}`
  const { data } = await db.from("sync_status").select("result").eq("key", key).maybeSingle()
  const saved = data?.result as { current?: string; idea?: string } | null
  if (saved?.current === p.title && saved.idea) return { ...base, idea: saved.idea, by: "claude", why: null }
  let why = "Claude found no better title with only words from our product page"
  try {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
    const idea = await write(p, it.store)
    if (idea) {
      await db.from("sync_status").upsert({ key, ran_at: new Date().toISOString(), ok: true, result: { current: p.title, idea } }, { onConflict: "key" })
      return { ...base, idea, by: "claude", why: null }
    }
  } catch (e) {
    why = `Claude couldn't write one (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})`
  }
  return { ...base, idea: withoutMaterials(p.title), by: "words", why }
}
