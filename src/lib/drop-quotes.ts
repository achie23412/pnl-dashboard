// After deleting or rejecting listings (Product Launch, Product Importer): one call that takes their products off Ready
// for Quotation and USAdrop's sheet (server: lib/deleted-quotes.ts). Returns the line for the page's message. deleted: how many were deleted now; more than that = products deleted earlier went too.
export async function dropQuotes(deleted: number): Promise<{ text: string; error: boolean }> {
  const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "drop_quotes" }) })
    .then((x) => x.json()).catch(() => ({ error: "no answer from the server" }))
  if (!r || r.error) return { text: `Not taken off Ready for Quotation yet: ${r?.error || "no answer from the server"}. It is tried again every 2 hours`, error: true }
  const off = (r.removed?.length || 0) + (r.hidden || 0)
  const rows = r.sheet?.removed || 0, moved = r.sheet?.moved || 0
  const parts = [
    off ? `${off} off Ready for Quotation${off > deleted ? " (with ones deleted earlier)" : ""}` : "",
    rows ? `${rows} off USAdrop's sheet` : "",
    moved ? `${moved} ${moved === 1 ? "stays" : "stay"} in USAdrop's sheet for another store` : "",
    r.sheet_error ? `${r.sheet_error}. It is tried again every 2 hours` : "",
  ].filter(Boolean)
  return { text: parts.join(" · "), error: !!r.sheet_error }
}
