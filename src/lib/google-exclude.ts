// Exclude on Google Ads Scaling (owner, 25 Dec 2026): the only thing the dashboard changes in Google Ads. It runs on the
// owner's click only, never by itself. Google first checks the change without making it, then makes all of it or none,
// and what the page says comes from reading the campaign back. What to send is worked out in google-exclude-rules.ts.
import { unstable_cache, revalidateTag } from "next/cache"
import { googleAccountOf, googleAdsDirectConfigured, googleMutate, googleRows } from "./google-ads-direct"
import { SHOPPING_QUERY, TREE_QUERY, excludePlan, exclusionsIn, isExcluded, nodesOf, type ListingNode, type Seen } from "./google-exclude-rules"

const TAG = "google-excluded"
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function account(store: string): Promise<string> {
  const id = googleAccountOf(store)
  if (!id) throw new Error(`${store} has no Google Ads account on the dashboard`)
  if (!(await googleAdsDirectConfigured())) throw new Error("Google Ads isn't connected: connect it in Store Settings")
  return id
}
const readTree = async (customer: string): Promise<ListingNode[]> => nodesOf(await googleRows(customer, TREE_QUERY))

// Read at most once in 3 hours per store and after every exclusion (Google's daily limit). After an error: 15 minutes
// without asking, because the page loads itself every 3 minutes.
const tree = unstable_cache(async (customer: string) => readTree(customer), ["google-listing-groups-v1"], { revalidate: 3 * 3600, tags: [TAG] })
const failedAt = new Map<string, { until: number; error: string }>()
/** Which of these Item IDs get no ads any more in Google Ads, and where was looked. Throws when Google can't be read. */
export async function excludedOf(store: string, itemIds: string[]): Promise<Seen> {
  const f = failedAt.get(store)
  if (f && f.until > Date.now()) throw new Error(f.error)
  try {
    const nodes = await tree(await account(store))
    failedAt.delete(store)
    return exclusionsIn(nodes, itemIds)
  } catch (e) {
    failedAt.set(store, { until: Date.now() + 15 * 60_000, error: why(e) })
    throw e
  }
}

export type ExcludeAnswer = { done: string[]; left: string[]; campaigns: string[]; note?: string }

/** Excludes these Item IDs in every running Performance Max campaign of the store. */
export async function excludeItems(store: string, itemIds: string[]): Promise<ExcludeAnswer> {
  const customer = await account(store)
  const [nodes, shopping] = await Promise.all([readTree(customer), googleRows(customer, SHOPPING_QUERY)])
  const plan = excludePlan(nodes, itemIds)
  if (plan.error !== undefined) throw new Error(plan.error)
  const names = (shopping as { campaign?: { name?: string } }[]).map((r) => `"${r.campaign?.name || ""}"`)
  const note = names.length ? `${names.join(", ")} is a standard Shopping campaign: exclude there by hand.` : undefined
  if (!plan.ops.length) return { done: itemIds, left: [], campaigns: [], note } // excluded already, in Google Ads itself

  try {
    await googleMutate(customer, plan.ops, true)
  } catch (e) {
    throw new Error(`Google doesn't accept this change, so nothing was excluded. ${why(e)}`)
  }
  // No answer is not a no: what the campaign looks like now decides
  let failed: string | null = null
  try { await googleMutate(customer, plan.ops, false) } catch (e) { failed = why(e) }
  revalidateTag(TAG)
  failedAt.delete(store)
  let now: ListingNode[]
  try { now = await readTree(customer) } catch (e) {
    throw new Error(`${failed ? `Google gave an error (${failed})` : "Google accepted it"}, but the campaign couldn't be read back, so check it in Google Ads. ${why(e)}`)
  }
  const done = itemIds.filter((id) => isExcluded(now, id)), left = itemIds.filter((id) => !done.includes(id))
  if (failed && !done.length) throw new Error(`Nothing was excluded. ${failed}`)
  return { done, left, campaigns: plan.campaigns, note }
}
