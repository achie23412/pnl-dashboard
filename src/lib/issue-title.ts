// The new title, description and key features for a "Material / quality" issue from USAdrop: no material in them (owner,
// 23 Dec 2026: first the title, then "everything for this is then getting fixed url description??" and "Build it"). The
// URL, Google's search text and the photo texts follow from them (listing-materials.ts). Server only.
// Claude writes with the owner's listing prompt (listing-sop.ts, word for word) from our own product page and photo.
// Nothing made up: a word that isn't on our page, a colour in the title or a material = one more try, then only the
// material words are taken out. Keano sees it, can change it, and only Approve writes it to Shopify (issue-fix-apply.ts).
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { LISTING_SOP_PROMPT } from "./listing-sop"
import { LISTING_MODEL, parseListing } from "./listing-workflow"
import { ideaProblems, materialNames, materialsIn, withoutMaterials } from "./title-materials"
import { plain, splitDescription, textIdeaProblems, withoutMaterialText, type Page } from "./listing-materials"
import type { SupplierIssue } from "./supplier-issues"

// by: "claude" = written new; "words" = only the material words taken out (why = the reason Claude's text isn't used);
// "none" = the title names no material. text null = the description names none either, or it is changed by hand (own)
type By = "claude" | "words"
export type TextIdea = { description: string; features: string[]; by: By; why: string | null }
export type TitleIdea = { current: string; idea: string; by: By | "none"; why: string | null; page: Page; text: TextIdea | null; own: boolean }
type P = { title: string; handle: string; status: string; descriptionHtml: string; productType: string; seo: { title: string | null; description: string | null } | null; media: { nodes: { id: string; alt: string | null }[] }; options: { name: string; values: string[] }[]; featuredMedia: { preview: { image: { url: string } | null } | null } | null }

// Everything on the product page that can name a material, as it is in Shopify now
export const PAGE_FIELDS = "title handle status descriptionHtml seo { title description } media(first: 250) { nodes { id alt } }"
export const toPage = (p: Pick<P, "title" | "handle" | "status" | "descriptionHtml" | "seo" | "media">): Page =>
  ({ title: p.title, handle: p.handle, status: p.status, html: p.descriptionHtml || "", seoTitle: p.seo?.title || null, seoText: p.seo?.description || null, photos: (p.media?.nodes || []).map((m) => ({ id: m.id, alt: m.alt || null })) })

async function write(p: P, store: string): Promise<string | null> {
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

// The description and key features, the same way: sentences that name no material stay word for word
async function writeText(p: P, store: string, now: { description: string; features: string[] }): Promise<{ description: string; features: string[] } | null> {
  const page = { title: p.title, text: `${now.description} ${now.features.join(" ")} ${p.productType}` }
  const client = new Anthropic()
  const ask = [
    "Product information (our own product page):",
    `Title: ${withoutMaterials(p.title)}`,
    `Description: ${now.description.slice(0, 4000)}`,
    `Key features:\n${now.features.map((f) => `- ${f}`).join("\n")}`,
    p.productType ? `Product type: ${p.productType}` : "",
    `Options: ${p.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" | ")}`,
    `Target store: ${store}`,
    `Extra notes from the store owner: the supplier ships this product in another material than our page says. The new description and key features name no material or fabric at all, also not as a look, effect, lining or blend (now they name: ${materialNames(`${now.description} ${now.features.join(" ")}`).join(", ")}). Keep every sentence that names no material exactly as it is. Say the other sentences again without the material. A key feature about the material becomes another attribute that is written in the product information. Use only words and attributes that are written in the product information above, nothing new.`,
    "Only the description and the key features change: return only the \"Description:\" and \"Key Features:\" parts.",
  ].filter(Boolean).join("\n")
  let best: { description: string; features: string[] } | null = null, again = ""
  for (let i = 0; i < 2; i++) {
    const res = await client.messages.create({
      model: LISTING_MODEL,
      max_tokens: 3000,
      system: LISTING_SOP_PROMPT,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: ask + again }],
    } as unknown as Anthropic.MessageCreateParamsNonStreaming)
    if ((res.stop_reason as string) === "refusal") return best
    const raw = parseListing(res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join(""))
    const t = { description: raw.description.replace(/\s+/g, " ").trim(), features: raw.features.map((f) => f.replace(/\s+/g, " ").trim()) }
    const { hard, soft } = textIdeaProblems(t, page)
    if (!hard.length) best = t
    if (!hard.length && !soft.length) return t
    again = `\n\nYour previous answer:\nDescription: ${t.description || "(none)"}\nKey Features:\n${t.features.join("\n") || "(none)"}\nA check found these problems. Fix every one of them:\n${[...hard, ...soft].map((x) => `- ${x}`).join("\n")}`
  }
  return best
}

// Written once per text: the page asks again on every visit. from = the text it was written from
async function once<T>(key: string, from: string, make: () => Promise<T | null>, none: string): Promise<{ idea: T; why: null } | { idea: null; why: string }> {
  const db = getServiceClient()
  const { data } = await db.from("sync_status").select("result").eq("key", key).maybeSingle()
  const saved = data?.result as { current?: string; idea?: T } | null
  if (saved?.current === from && saved.idea) return { idea: saved.idea, why: null }
  try {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
    const idea = await make()
    if (!idea) return { idea: null, why: none }
    await db.from("sync_status").upsert({ key, ran_at: new Date().toISOString(), ok: true, result: { current: from, idea } }, { onConflict: "key" })
    return { idea, why: null }
  } catch (e) {
    return { idea: null, why: `Claude couldn't write one (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})` }
  }
}

export async function titleIdea(it: SupplierIssue): Promise<TitleIdea> {
  if (!it.product_id) throw new Error("the issue has no Shopify product linked")
  const d = await gql(it.store, `query($id: ID!) { product(id: $id) { ${PAGE_FIELDS} productType options { name values } featuredMedia { preview { image { url } } } } }`, { id: `gid://shopify/Product/${it.product_id}` })
  if (!d.product) throw new Error("product not found in Shopify (deleted?)")
  const p = d.product as P, page = toPage(p), now = splitDescription(page.html)
  const inTitle = materialsIn(p.title).length > 0, inText = materialsIn(plain(page.html)).length > 0
  const [title, text] = await Promise.all([
    inTitle ? once(`issue-title:${it.store}:${it.product_id}`, p.title, () => write(p, it.store), "Claude found no better title with only words from our product page") : null,
    inText && !now.own ? once(`issue-listing:${it.store}:${it.product_id}`, plain(page.html), () => writeText(p, it.store, now), "Claude found no better text with only words from our product page") : null,
  ])
  return {
    current: p.title, page, own: inText && now.own,
    ...(title ? { idea: title.idea || withoutMaterials(p.title), by: title.idea ? "claude" as const : "words" as const, why: title.why } : { idea: p.title, by: "none" as const, why: null }),
    text: text ? { ...(text.idea || withoutMaterialText(now)), by: text.idea ? "claude" : "words", why: text.why } : null,
  }
}
