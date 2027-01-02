// Excluding an Item ID (one size or colour) from a Performance Max campaign, worked out without asking Google anything
// (owner, 25 Dec 2026: "exclude/ draft button"). No imports, so npm test can run it. google-exclude.ts talks to Google.
//
// In Performance Max the products of an asset group are a tree of "listing groups": one root, either "All products"
// (UNIT_INCLUDED) or split into parts (SUBDIVISION). A split by Item ID has one child per Item ID plus one child without
// a value: "Everything else". Excluding = the Item ID gets its own child of the type UNIT_EXCLUDED. A node's type can't
// be changed, so "All products" is taken away and made again as a split, in the same request: Google does all of it or
// nothing of it.
export type ListingNode = {
  campaign: string
  group: string // the asset group, customers/<id>/assetGroups/<id>
  name: string // the node, customers/<id>/assetGroupListingGroupFilters/<asset group>~<id>
  parent: string | null // null = the root
  type: string // SUBDIVISION, UNIT_INCLUDED or UNIT_EXCLUDED
  source: string
  itemId: string | null // null = not an Item ID: the root, "Everything else", or a split by brand, type …
}
type Row = {
  campaign?: { name?: string }
  assetGroup?: { resourceName?: string }
  assetGroupListingGroupFilter?: { resourceName?: string; type?: string; parentListingGroupFilter?: string; listingSource?: string; caseValue?: { productItemId?: { value?: string } } }
}

// Running campaigns and asset groups only: that is where the money goes
export const TREE_QUERY = `SELECT campaign.name, asset_group.resource_name, asset_group_listing_group_filter.resource_name, asset_group_listing_group_filter.type, asset_group_listing_group_filter.parent_listing_group_filter, asset_group_listing_group_filter.listing_source, asset_group_listing_group_filter.case_value.product_item_id.value FROM asset_group_listing_group_filter WHERE campaign.status = 'ENABLED' AND asset_group.status = 'ENABLED'`
// A standard Shopping campaign has no asset groups: the button can't exclude there, so it says so
export const SHOPPING_QUERY = "SELECT campaign.name FROM campaign WHERE campaign.status = 'ENABLED' AND campaign.advertising_channel_type = 'SHOPPING'"

export function nodesOf(rows: unknown[]): ListingNode[] {
  const out: ListingNode[] = []
  for (const r of rows as Row[]) {
    const f = r.assetGroupListingGroupFilter
    if (!f?.resourceName || !r.assetGroup?.resourceName || f.listingSource === "WEBPAGE") continue // web pages, not products
    out.push({
      campaign: r.campaign?.name || "", group: r.assetGroup.resourceName, name: f.resourceName, parent: f.parentListingGroupFilter || null,
      type: f.type || "", source: f.listingSource || "SHOPPING", itemId: f.caseValue?.productItemId?.value || null,
    })
  }
  return out
}

// Google keeps Item IDs in small letters in one place and with the country in capitals in another: the same item
const key = (id: string) => id.trim().toLowerCase()

function groupsOf(nodes: ListingNode[]): ListingNode[][] {
  const by = new Map<string, ListingNode[]>()
  for (const n of nodes) by.set(n.group, [...(by.get(n.group) || []), n])
  return Array.from(by.values())
}

type Look = { state: "excluded" | "included" | "unknown"; root: ListingNode | null; own: ListingNode | null }
/** Does this Item ID still get ads in this asset group? "unknown" = split by brand, type …, where only Google can tell. */
function look(group: ListingNode[], itemId: string): Look {
  const root = group.find((n) => !n.parent) || null
  const own = group.find((n) => n.itemId && key(n.itemId) === key(itemId)) || null
  if (own?.type === "UNIT_EXCLUDED") return { state: "excluded", root, own }
  if (!root) return { state: "unknown", root, own }
  if (root.type !== "SUBDIVISION") return { state: root.type === "UNIT_EXCLUDED" ? "excluded" : "included", root, own }
  const parts = group.filter((n) => n.parent === root.name), rest = parts.filter((n) => !n.itemId)
  if (rest.length !== 1 || rest.length === parts.length) return { state: "unknown", root, own } // not a split by Item ID
  if (own) return { state: own.type === "UNIT_INCLUDED" && own.parent === root.name ? "included" : "unknown", root, own }
  // Not named = part of "Everything else"; a winner campaign excludes that and names its winners
  return { state: rest[0].type === "UNIT_EXCLUDED" ? "excluded" : "included", root, own }
}

/** Gets no ads in any running asset group. Without one asset group nothing is known, so nothing is called excluded. */
export function isExcluded(nodes: ListingNode[], itemId: string): boolean {
  const groups = groupsOf(nodes)
  return groups.length > 0 && groups.every((g) => look(g, itemId).state === "excluded")
}

// Which of these Item IDs are excluded, and what can't be told from here (owner, 2 Jan 2027: "go fix all", Re-check
// exclusions). unsure = no ads in the other asset groups, but one is split by brand, type …, where only Google can tell.
// campaigns = where was looked. None = nothing is known: a standard Shopping campaign has no asset groups, and "not
// excluded" would sound like it was looked at.
export type Seen = { excluded: string[]; unsure: string[]; campaigns: string[] }
export function exclusionsIn(nodes: ListingNode[], itemIds: string[]): Seen {
  const groups = groupsOf(nodes)
  const states = itemIds.map((id) => groups.map((g) => look(g, id).state))
  return {
    excluded: itemIds.filter((_, i) => groups.length > 0 && states[i].every((s) => s === "excluded")),
    unsure: itemIds.filter((_, i) => states[i].includes("unknown") && !states[i].includes("included")),
    campaigns: Array.from(new Set(nodes.map((n) => n.campaign))),
  }
}

export type Operation = { assetGroupListingGroupFilterOperation: { remove: string } | { create: Record<string, unknown> } }
export type Plan = { ops: Operation[]; campaigns: string[]; error?: undefined } | { error: string }

/** Every change that excludes these Item IDs in every running asset group. No changes = they are all excluded already. */
export function excludePlan(nodes: ListingNode[], itemIds: string[]): Plan {
  const groups = groupsOf(nodes)
  if (!groups.length) return { error: "This store has no running Performance Max campaign with products in Google Ads" }
  const ids = Array.from(new Map(itemIds.map((x) => [key(x), key(x)])).values())
  const removes: Operation[] = [], creates: Operation[] = [], campaigns = new Set<string>()
  let temp = 0 // a new node gets a negative number until Google gives it its own
  for (const group of groups) {
    const todo = ids.map((id) => ({ id, ...look(group, id) })).filter((x) => x.state !== "excluded")
    if (!todo.length) continue
    const { campaign, group: assetGroup } = group[0]
    if (todo.some((x) => x.state === "unknown")) return { error: `"${campaign}" isn't split by Item ID in Google Ads, so exclude there by hand. Nothing was changed` }
    campaigns.add(campaign)
    const root = todo[0].root!
    const newName = () => `${assetGroup.replace("/assetGroups/", "/assetGroupListingGroupFilters/")}~${--temp}`
    const create = (parent: string | null, type: string, itemId?: string | null) => {
      const resourceName = newName()
      creates.push({ assetGroupListingGroupFilterOperation: { create: {
        resourceName, assetGroup, type, listingSource: root.source,
        ...(parent ? { parentListingGroupFilter: parent, caseValue: { productItemId: itemId ? { value: itemId } : {} } } : {}),
      } } })
      return resourceName
    }
    const remove = (n: ListingNode) => removes.push({ assetGroupListingGroupFilterOperation: { remove: n.name } })
    let parent = root.name
    if (root.type !== "SUBDIVISION") { // "All products" → a split where everything else stays included
      remove(root)
      parent = create(null, "SUBDIVISION")
      create(parent, "UNIT_INCLUDED")
    }
    for (const x of todo) {
      if (x.own) remove(x.own)
      create(parent, "UNIT_EXCLUDED", x.id)
    }
  }
  return { ops: [...removes, ...creates], campaigns: Array.from(campaigns) }
}
