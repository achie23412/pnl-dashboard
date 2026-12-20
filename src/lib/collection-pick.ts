// A new product goes into ONE gender collection and ONE category collection (owner rule: "1 gender + 1 category tag").
// Claude picks the collections (listing-workflow.ts planCollections); its reply could hold two categories, which put a
// draft in two category collections (audit, 20 Dec 2026). This keeps the first gender pick (both genders only when the
// title says unisex) and the first category pick (a women-… / men-… tag first, else the first other pick).
// Pure (no imports): tests/collection-pick.test.mjs loads this file directly.

export const GENDER_TAG = /^(women|men)$/i
export const CATEGORY_TAG = /^(women|men)-[a-z0-9-]+$/i

export type PickOption = { title: string; tags?: string[]; collectionId?: string }

const isGender = (o: PickOption) => (o.tags?.length ? o.tags.every((t) => GENDER_TAG.test(t.trim())) : GENDER_TAG.test(o.title.trim()))
const genderOf = (o: PickOption) => (o.tags?.[0] || o.title).trim().toLowerCase()

export function onePerKind<T extends PickOption>(picked: T[], productTitle: string): T[] {
  const unisex = /\bunisex\b/i.test(productTitle)
  const genders: T[] = []
  for (const o of picked.filter(isGender)) {
    if (!genders.length) genders.push(o)
    else if (unisex && genders.length < 2 && genderOf(o) !== genderOf(genders[0])) genders.push(o)
  }
  const rest = picked.filter((o) => !isGender(o))
  const category = rest.find((o) => o.tags?.some((t) => CATEGORY_TAG.test(t.trim()))) || rest[0]
  return picked.filter((o) => genders.includes(o) || o === category)
}
