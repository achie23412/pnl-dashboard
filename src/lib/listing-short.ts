// A listing in the lists of Product Launch and Product Importer: what a row shows, never its long texts (owner, 2 Jan 2027:
// "go fix all"). Every listing with its source text, all photos and both descriptions made the answer 5 MB, so both pages
// opened slowly. The whole listing is read when a row is opened (?id=). The types make sure a short one can't be edited or
// saved as if it were whole: it has no description at all. Pure, so the page, the server and npm test share it.
import { checkListing, type GmcIssue } from "./gmc-check"
import type { SourceProduct, GeneratedListing } from "./listing-workflow"

// images = the first photo only
export type ShortSource = Pick<SourceProduct, "title" | "images" | "price" | "currency" | "srcPrice" | "compareAt" | "switchedFrom">
export type ShortText = { title: string }
// What the Google check finds in the whole text, counted. null = nothing to check yet, or not checked (a rejected one)
export type GoogleCheck = { critical: number; tips: number } | null

type Whole = { before: SourceProduct | null; after: GeneratedListing | null; price: number | null }

// The Google check of a listing with its source: the one rule for the server and the pages
export const listingIssues = (before: SourceProduct, after: GeneratedListing, price: number | null): GmcIssue[] =>
  checkListing(
    { ...after, price, images: before.images, variants: before.variants },
    `${before.title} ${before.description} ${before.productType} ${before.tags.join(" ")}`,
  )
export const googleCheck = (j: Whole): GoogleCheck => {
  if (!j.before || !j.after) return null
  const all = listingIssues(j.before, j.after, j.price)
  const critical = all.filter((i) => i.level === "critical").length
  return { critical, tips: all.length - critical }
}

// A whole listing (the answer of a save or an action) as a row of the list
export function shortListing<T extends Whole>(j: T): Omit<T, "before" | "after"> & { before: ShortSource | null; after: ShortText | null; google: GoogleCheck } {
  const b = j.before
  return {
    ...j, google: googleCheck(j), after: j.after ? { title: j.after.title } : null,
    before: b ? { title: b.title, images: (b.images || []).slice(0, 1), price: b.price, currency: b.currency, srcPrice: b.srcPrice, compareAt: b.compareAt, switchedFrom: b.switchedFrom } : null,
  }
}

// The same row straight from the database, so the long texts aren't even read there
export const SHORT_COLUMNS = "id,created_at,updated_at,store,source_url,status,price,error,shopify_product_id,shopify_admin_url,published_at,notes,"
  + "title:after->>title,src_title:before->>title,src_img:before->images->>0,src_price:before->price,src_currency:before->>currency,src_orig:before->srcPrice,src_compare:before->compareAt,src_from:before->>switchedFrom"
export type ShortRow = { title: string | null; src_title: string | null; src_img: string | null; src_price: number | null; src_currency: string | null; src_orig: number | null; src_compare: number | null; src_from: string | null }
export function fromShortRow<T extends ShortRow>(r: T): Omit<T, keyof ShortRow> & { before: ShortSource | null; after: ShortText | null } {
  const { title, src_title, src_img, src_price, src_currency, src_orig, src_compare, src_from, ...row } = r
  return {
    ...row, after: title == null ? null : { title },
    before: src_title == null ? null : { title: src_title, images: src_img ? [src_img] : [], price: src_price, currency: src_currency, srcPrice: src_orig, compareAt: src_compare, switchedFrom: src_from },
  }
}

// An edit panel sends the whole text back. An emptied title or description over a written one is never saved: that is a
// text that wasn't read completely, or a slip. null = fine
export function cutText(was: GeneratedListing | null, now: unknown): string | null {
  const t = now as Partial<GeneratedListing> | null
  const whole = !!t && typeof t.title === "string" && typeof t.description === "string" && Array.isArray(t.features) && Array.isArray(t.fileNames)
  if (!whole) return "The text wasn't complete, so nothing was saved. Open the listing again."
  if (was?.title?.trim() && !t!.title!.trim()) return "The title is empty, so nothing was saved."
  if (was?.description?.trim() && !t!.description!.trim()) return "The description is empty, so nothing was saved."
  return null
}
