// Links built from outside data (scraped stores, feeds, URLs typed into a form) only work when they
// start with http:// or https://. React 18 still runs a "javascript:..." href when it is clicked,
// so anything else becomes no link at all.
export function safeHref(url: string | null | undefined): string | undefined {
  if (typeof url !== "string") return undefined
  const u = url.trim()
  return /^https?:\/\//i.test(u) ? u : undefined
}
