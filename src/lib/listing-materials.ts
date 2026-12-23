// Everything on our product page that can name a material: title, description, key features, URL, Google search title and
// text, and the texts of the photos. Owner, 23 Dec 2026, about the title fix on USAdrop Issues: "everything for this is
// then getting fixed url description??", then "Build it": one Approve changes them all. Pure (no server imports): the page,
// the server (issue-title.ts, issue-fix-apply.ts) and npm test use the same rules.
import { materialNames, materialsIn, textWithoutMaterials, titleProblem } from "./title-materials"

export type Alt = { id: string; alt: string | null }
export type Page = { title: string; handle: string; status: string; html: string; seoTitle: string | null; seoText: string | null; photos: Alt[] }
// What Keano approved. description / handle left out = that part stays as it is
export type Wanted = { title: string; description?: string; features?: string[]; handle?: string }
type Part = { from: string; to: string }
export type Changes = { title?: Part; html?: Part; handle?: Part; seoTitle?: Part; seoText?: Part; photos?: (Part & { id: string })[] }

export const plain = (html: string) => (html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim()

// Our listings are one description and a list of "Attribute: value" lines (listingHtml). own = the page has a photo, table,
// link or heading of its own in it: writing it new would lose that, so it is changed by hand.
export function splitDescription(html: string): { description: string; features: string[]; own: boolean } {
  const h = (html || "").replace(/<(h[1-6]|p|strong|b)\b[^>]*>\s*(?:<[^>]+>\s*)*key features:?\s*(?:<\/[^>]+>\s*)*<\/\1>/gi, " ")
  const own = /<(img|table|iframe|video|svg|a|form|style|script|h[1-6])\b/i.test(h)
  const lines = h.replace(/<li\b[^>]*>/gi, "\n\u0002").replace(/<(?:br|\/?p|\/?div|\/?ul|\/?ol|\/li)\b[^>]*>/gi, "\n").split("\n").map((l) => ({ item: l.includes("\u0002"), text: plain(l.replace("\u0002", " ")) })).filter((l) => l.text && !/^key features:?$/i.test(l.text))
  const isFeature = (l: { item: boolean; text: string }) => l.item || /^[A-Z][A-Za-z /&-]{1,28}: \S/.test(l.text)
  return { description: lines.filter((l) => !isFeature(l)).map((l) => l.text).join(" "), features: lines.filter(isFeature).map((l) => l.text), own }
}

const wordsOf = (t: string) => t.toLowerCase().replace(/['’]/g, "").split(/[^a-zà-ÿ0-9]+/).filter(Boolean)
// A key feature that says nothing once its material is gone ("Lining: Sherpa-style lining" → "Lining: lining")
const empty = (f: string) => { const i = f.indexOf(":"), label = wordsOf(f.slice(0, i)); return i >= 0 && wordsOf(f.slice(i + 1)).every((w) => label.includes(w)) }
export const withoutMaterialText = (d: { description: string; features: string[] }) => ({
  description: textWithoutMaterials(d.description),
  features: d.features.map((f) => (materialsIn(f).length ? textWithoutMaterials(f) : f)).filter((f) => f && !empty(f)),
})

// The URL of a title, the way Shopify makes it: "Men's Zip Jacket – Stand Collar" → mens-zip-jacket-stand-collar
export const slugOf = (title: string) => title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 200).replace(/-+$/, "")
export const slugMaterials = (handle: string) => materialNames(handle.replace(/-/g, " "))

// Why this can't go to Shopify (null = it can). Also checked by the server before anything is changed.
export function textProblem(description: string, features: string[]): string | null {
  const all = [description, ...features].join("\n")
  if (wordsOf(description).length < 5) return "write the description first"
  if (/\*\*|(?:^|\n)\s*(?:title|description|key features|file names):/i.test(all)) return "the description has leftover AI text"
  const m = materialNames(all)
  return m.length ? `the description still names a material: ${m.join(", ")}` : null
}
export function handleProblem(handle: string): string | null {
  if (!/[a-z]{3}/.test(handle)) return "write the URL first"
  if (handle !== slugOf(handle)) return "the URL can only have small letters, numbers and dashes"
  const m = slugMaterials(handle)
  return m.length ? `the URL still names a material: ${m.join(", ")}` : null
}
export function wantedProblem(w: Wanted, now: Pick<Page, "title" | "handle">): string | null {
  return (w.title.trim() !== now.title.trim() || materialsIn(now.title).length ? titleProblem(w.title, now.title) : null)
    || (w.description != null ? textProblem(w.description, w.features || []) : null)
    || (w.handle != null && w.handle !== now.handle ? handleProblem(w.handle) : null)
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const html = (description: string, features: string[]) => `<p>${esc(description)}</p>${features.length ? `<ul>${features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}`

// What changes in Shopify: Keano's title, description and URL, and by itself every search and photo text that names a material
export function changesFor(now: Page, w: Wanted): Changes {
  const out: Changes = {}
  const title = w.title.replace(/\s+/g, " ").trim()
  if (title && title !== now.title) out.title = { from: now.title, to: title }
  if (w.description != null) {
    const to = html(w.description.replace(/\s+/g, " ").trim(), (w.features || []).map((f) => f.replace(/\s+/g, " ").trim()).filter(Boolean))
    if (plain(to) !== plain(now.html)) out.html = { from: now.html, to }
  }
  if (w.handle && w.handle !== now.handle) out.handle = { from: now.handle, to: w.handle }
  if (now.seoTitle && materialsIn(now.seoTitle).length) out.seoTitle = { from: now.seoTitle, to: title || now.title }
  if (now.seoText && materialsIn(now.seoText).length) out.seoText = { from: now.seoText, to: textWithoutMaterials(now.seoText) }
  const photos = now.photos.filter((p) => p.alt && materialsIn(p.alt).length).map((p) => ({ id: p.id, from: p.alt!, to: textWithoutMaterials(p.alt!) || title || now.title }))
  if (photos.length) out.photos = photos
  return out
}

// The same changes the other way round, only for what still is the way we left it (skipped = changed by someone since)
export function changesBack(now: Page, c: Changes): { back: Changes; skipped: string[] } {
  const back: Changes = {}, skipped: string[] = []
  const turn = (k: "title" | "html" | "handle" | "seoTitle" | "seoText", is: string | null, same = (a: string, b: string) => a === b) => {
    const p = c[k]
    if (!p) return
    if (is != null && same(is, p.to)) back[k] = { from: p.to, to: p.from }
    else skipped.push(PART[k])
  }
  turn("title", now.title); turn("html", now.html, (a, b) => plain(a) === plain(b)); turn("handle", now.handle); turn("seoTitle", now.seoTitle); turn("seoText", now.seoText)
  const photos = (c.photos || []).filter((p) => now.photos.some((x) => x.id === p.id && x.alt === p.to)).map((p) => ({ id: p.id, from: p.to, to: p.from }))
  if (photos.length) back.photos = photos
  if ((c.photos?.length || 0) > photos.length) skipped.push("photo texts")
  return { back, skipped }
}

const PART = { title: "title", html: "description", handle: "URL", seoTitle: "Google search title", seoText: "Google search text" }
export const isEmpty = (c: Changes) => !Object.values(c).some(Boolean)
// "title, description, URL, Google search text and 2 photo texts"
export function partsOf(c: Changes): string {
  const l = [...(Object.keys(PART) as (keyof typeof PART)[]).filter((k) => c[k]).map((k) => PART[k]), ...(c.photos?.length ? [c.photos.length === 1 ? "1 photo text" : `${c.photos.length} photo texts`] : [])]
  return l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0] || ""
}
// What on the page still names a material: "description (faux leather)"
export function stillNames(p: Page): string[] {
  const out: string[] = []
  const add = (what: string, m: string[]) => { if (m.length) out.push(`${what} (${m.join(", ")})`) }
  add("title", materialNames(p.title)); add("description", materialNames(plain(p.html))); add("URL", slugMaterials(p.handle))
  add("Google search title", materialNames(p.seoTitle || "")); add("Google search text", materialNames(p.seoText || ""))
  add("photo texts", materialNames(p.photos.map((x) => x.alt || "").join(" | ")))
  return out
}

// A description Claude wrote, against our own product page. hard = never shown (a material, or a word that isn't on our
// page: nothing made up); soft = worth one more try (five sentences, three "Attribute: value" features).
const SMALL = new Set(("a an and are as at be both but by can each either for from has have here how if in into is it its more no nor not of off on one or other out over so some such than that the their them then there these they this those through to under up was well when where which while will with without you your also all any " +
  "add adds adding come comes give gives giving go goes keep keeps make makes need needs offer offers pair pairs run runs running show shows showing sit sits suit suits suitable work works wear worn feature features featuring include includes including finish finishes finished available plus along around across near next set piece item product").split(" "))
// The name of an attribute before the colon isn't a claim about the product
const LABELS = new Set("attribute closure collar cuffs design detail details fastening fit front hem length neckline occasion pattern pockets season shape sleeves style".split(" "))
const stem = (w: string) => w.replace(/(?:es|s)$/, "")
export function textIdeaProblems(t: { description: string; features: string[] }, page: { title: string; text: string }): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = []
  const p = textProblem(t.description, t.features)
  if (p) hard.push(p)
  const known = new Set(wordsOf(`${page.title} ${page.text}`).map(stem))
  const claims = [t.description, ...t.features.map((f) => { const i = f.indexOf(":"); return i < 0 ? f : `${wordsOf(f.slice(0, i)).filter((w) => !LABELS.has(w)).join(" ")} ${f.slice(i + 1)}` })].join(" ")
  const made = Array.from(new Set(wordsOf(claims).filter((w) => !SMALL.has(w) && !known.has(stem(w)))))
  if (made.length) hard.push(`not on our product page: ${made.join(", ")}`)
  const n = t.description.split(/[.!?](?:\s|$)/).filter((s) => s.trim()).length
  if (n !== 5) soft.push(`${n} sentences in the description, write exactly five`)
  if (t.features.length !== 3 || t.features.some((f) => !/^[^:]{2,30}: \S/.test(f))) soft.push(`exactly three key features, each "Attribute: Description"`)
  if (t.features.some(empty)) soft.push("a key feature only repeats its own name")
  return { hard, soft }
}
