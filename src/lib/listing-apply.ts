// Writes a product page without materials to Shopify, and puts it back (USAdrop Issues → "New title, description and URL
// without materials"; owner, 23 Dec 2026). Server only; used by issue-fix-apply.ts. In one go: title, description, key
// features, URL, Google's search title and text, and the photo texts. What Keano approved is checked again here first.
//  - The URL: Shopify sends the old link on to the new one, the size chart moves along (the theme finds it by the URL). Can
//    the chart not move, then the URL stays and that is said: a page without its size chart is worse than an old URL.
//  - Every part is read back; a part that isn't there is named, never called done. Photo file names stay (nobody sees them).
//  - A live product counts as one feed change, whatever changed on it. A draft isn't in the feed.
//  - Our own lookups by link or name keep working: product-urls.ts and a copy of USAdrop's agreed price.
import { gql } from "./variant-images"
import { feedRoom, logFeedChange } from "./gmc-health"
import { moveChart } from "./size-chart"
import { saveUrlChange } from "./product-urls"
import { loadAgreed, saveAgreed, titleKey } from "./usadrop-agreed"
import { ISSUE_DOMAINS } from "./supplier-issues"
import { PAGE_FIELDS, toPage } from "./issue-title"
import { changesBack, changesFor, isEmpty, partsOf, plain, stillNames, wantedProblem, type Changes, type Page, type Wanted } from "./listing-materials"

type Done = { done: Changes; left: string[]; is: Page }
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200)

export async function readPage(store: string, gid: string): Promise<Page> {
  const d = await gql(store, `query($id: ID!) { product(id: $id) { ${PAGE_FIELDS} } }`, { id: gid })
  if (!d.product) throw new Error("product not found in Shopify (deleted?)")
  return toPage(d.product)
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Does the old link send shoppers on to the new page? Asked on the store itself, a few times: Shopify needs a moment
async function forwards(store: string, from: string, to: string): Promise<string> {
  const domain = ISSUE_DOMAINS[store]
  let last = "the store didn't answer"
  for (let i = 0; i < 3; i++) {
    if (i) await wait(2000)
    try {
      const r = await fetch(`https://${domain}/products/${from}`, { headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard page check)" }, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(5000) })
      if (r.status >= 300 && r.status < 400 && new URL(r.headers.get("location") || "/", `https://${domain}`).pathname.endsWith(`/products/${to}`)) return "yes"
      last = `the store answers HTTP ${r.status}`
    } catch (e) { last = msgOf(e) }
  }
  return last
}

// back = putting the old page back: a URL another product took since then is left as it is, not an error
async function write(store: string, productId: string, now: Page, want: Changes, reason: string, back = false): Promise<Done | { error: string }> {
  const gid = `gid://shopify/Product/${productId}`
  const c: Changes = { ...want }, left: string[] = []
  const live = now.status === "ACTIVE"
  if (live) {
    const room = await feedRoom(store, productId, "title", "hard")
    if (!room.ok) return { error: room.error }
  }
  // The URL first: is it free, and can the size chart go with it?
  const names = { from: c.title?.from || now.title, to: c.title?.to || now.title }
  let chart: "moved" | "stays" = "stays"
  if (c.handle) {
    const other = (await gql(store, `query($h: String!) { productByIdentifier(identifier: { handle: $h }) { id } }`, { h: c.handle.to })).productByIdentifier as { id: string } | null
    if (other && other.id !== gid) {
      if (!back) return { error: `another product already has the URL "${c.handle.to}": change the URL` }
      left.push(`URL (another product has "${c.handle.to}" now)`)
      delete c.handle
    }
  }
  if (c.handle) {
    try { chart = await moveChart(store, gid, c.handle.from, c.handle.to, names) } catch (e) {
      left.push(`URL (its size chart can't move along: ${msgOf(e)})`)
      delete c.handle
    }
  }
  const chartBack = async () => { if (chart === "moved") await moveChart(store, gid, c.handle!.to, c.handle!.from, { from: names.to, to: names.from }) }
  const product = {
    id: gid,
    ...(c.title ? { title: c.title.to } : {}),
    ...(c.html ? { descriptionHtml: c.html.to } : {}),
    ...(c.handle ? { handle: c.handle.to, redirectNewHandle: true } : {}),
    // Both together: one of the two left out could empty it
    ...(c.seoTitle || c.seoText ? { seo: { title: c.seoTitle?.to ?? now.seoTitle, description: c.seoText?.to ?? now.seoText } } : {}),
  }
  if (Object.keys(product).length > 1) {
    try {
      const d = await gql(store, `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { message } } }`, { product })
      const errs = (d.productUpdate?.userErrors || []) as { message: string }[]
      if (errs.length) throw new Error(errs.map((e) => e.message).join("; "))
    } catch (e) {
      const lost = await chartBack().then(() => "", (x) => `. The size chart couldn't be put back under the old URL: ${msgOf(x)}`)
      return { error: `${msgOf(e)}${lost}` }
    }
  }
  let photoError = ""
  if (c.photos?.length) {
    try {
      const d = await gql(store, `mutation($id: ID!, $media: [UpdateMediaInput!]!) { productUpdateMedia(productId: $id, media: $media) { mediaUserErrors { message } } }`, { id: gid, media: c.photos.map((p) => ({ id: p.id, alt: p.to })) })
      photoError = ((d.productUpdateMedia?.mediaUserErrors || []) as { message: string }[]).map((e) => e.message).join("; ")
    } catch (e) { photoError = msgOf(e) }
  }

  // Read back: only what is really there counts as done
  const is = await readPage(store, gid).catch(() => wait(1500).then(() => readPage(store, gid)))
  const done: Changes = {}
  if (c.title) { if (is.title === c.title.to) done.title = c.title; else left.push(`title (Shopify still says "${is.title}")`) }
  if (c.html) { if (plain(is.html) === plain(c.html.to)) done.html = { ...c.html, to: is.html }; else left.push("description") }
  if (c.handle) {
    // Shopify can give another URL than asked: the size chart follows the one it really has
    if (is.handle !== c.handle.to && chart === "moved") {
      await moveChart(store, gid, c.handle.to, is.handle, { from: names.to, to: is.handle === now.handle ? names.from : names.to }).catch((e) => left.push(`size chart (it is saved under "${c.handle!.to}": ${msgOf(e)})`))
    }
    if (is.handle !== now.handle) done.handle = { from: now.handle, to: is.handle }
    else left.push("URL")
  }
  if (c.seoTitle) { if (is.seoTitle === c.seoTitle.to) done.seoTitle = c.seoTitle; else left.push("Google search title") }
  if (c.seoText) { if (is.seoText === c.seoText.to) done.seoText = c.seoText; else left.push("Google search text") }
  const photos = (c.photos || []).filter((p) => is.photos.some((x) => x.id === p.id && x.alt === p.to))
  if (photos.length) done.photos = photos
  const missed = (c.photos?.length || 0) - photos.length
  if (missed) left.push(`${missed} photo text${missed === 1 ? "" : "s"}${photoError ? ` (${photoError})` : ""}`)
  if (isEmpty(done)) return { error: `nothing changed in Shopify: ${left.join(", ")}` }

  if (live) await logFeedChange({ store, product_id: productId, title: now.title, reason, ...(done.title
    ? { kind: "title", old_value: done.title.from, new_value: done.title.to }
    : { kind: "settings", old_value: `named a material: ${partsOf(done)}`, new_value: "no material in it any more" }) })
  if (done.handle) {
    await saveUrlChange({ store, product_id: productId, ...done.handle }).catch((e) => left.push(`the dashboard's own list of old links (${msgOf(e)}): old supplier quotes with the old link may not be found`))
    if (live) {
      const f = await forwards(store, done.handle.from, done.handle.to)
      if (f !== "yes") left.push(`check of the old link (${f}): open it once yourself`)
    }
  }
  if (done.title || done.handle) await keepAgreed(store, now, is).catch((e) => left.push(`USAdrop's agreed price under the new name (${msgOf(e)})`))
  return { done, left, is }
}

// USAdrop's agreed price is found by link or name: the new name gets it too, the old one keeps it for the orders before
async function keepAgreed(store: string, was: Page, is: Page) {
  const all = (await loadAgreed()).filter((a) => a.store === store)
  const a = all.find((x) => x.handle === was.handle) || all.find((x) => titleKey(x.title) === titleKey(was.title))
  if (a) await saveAgreed([{ ...a, handle: is.handle, title: is.title }])
}

// Approve: what Keano approved, checked against the page as it is now
export async function applyListing(store: string, productId: string, want: Partial<Wanted>, reason: string): Promise<{ what: string; left?: string[]; done?: Changes } | { error: string }> {
  const now = await readPage(store, `gid://shopify/Product/${productId}`)
  if (!stillNames(now).length) return { what: `Nothing to change: the page in Shopify names no material ("${now.title}")` }
  const w: Wanted = { ...want, title: (want.title || "").replace(/\s+/g, " ").trim() }
  const wrong = wantedProblem(w, now)
  if (wrong) return { error: `not changed: ${wrong}` }
  const c = changesFor(now, w)
  if (isEmpty(c)) return { error: "nothing to change: write the new description or URL first" }
  const r = await write(store, productId, now, c, reason)
  if ("error" in r) return r
  const part = (x: string) => x.split(" (")[0].replace(/^\d+ (photo text)s?$/, "$1s")
  const still = stillNames(r.is).filter((x) => !r.left.some((l) => part(l) === part(x))) // said once
  const left = [...r.left, ...(still.length ? [`still names a material: ${still.join(", ")}`] : [])]
  return { what: `Changed in Shopify (read back): ${partsOf(r.done)}${r.done.title ? `. Title was "${r.done.title.from}"` : ""}`, ...(left.length ? { left } : {}), done: r.done }
}

// Put everything back: only what is still the way Approve left it
export async function undoListing(store: string, productId: string, c: Changes, reason: string): Promise<{ ok: true; what: string } | { ok: false; error: string }> {
  const now = await readPage(store, `gid://shopify/Product/${productId}`)
  const { back, skipped } = changesBack(now, c)
  const kept = skipped.length ? `Not changed: ${skipped.join(", ")} (changed again since)` : ""
  if (isEmpty(back)) return { ok: true, what: kept }
  const r = await write(store, productId, now, back, reason, true)
  if ("error" in r) return { ok: false, error: r.error }
  return { ok: true, what: [`Put back in Shopify (read back): ${partsOf(r.done)}`, kept, r.left.length ? `Not put back: ${r.left.join(", ")}` : ""].filter(Boolean).join(". ") }
}
