"use client"
// GMC check (Product Importer tab): check one product against Google Merchant Center rules
// before it goes in a Google store. Paste a Shopify product link (ours, a
// supplier's or a competitor's) or type the listing in by hand.
import { useMemo, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import Link from "next/link"
import { Panel, Badge, Button, Notice, EmptyState } from "@/components/ui"
import { checkLiveProduct, type LiveIssue, type LiveProductInput } from "@/lib/gmc-check"

const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const stripHtml = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()

type Scanned = { input: LiveProductInput; url: string | null; image: string | null; issues: LiveIssue[] }

// https://shop.com/products/handle?variant=1 -> https://shop.com/products/handle.json
function productJsonUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim().startsWith("http") ? raw.trim() : `https://${raw.trim()}`)
    const m = u.pathname.match(/\/products\/([^/?#]+)/)
    if (!m) return null
    return `${u.origin}/products/${m[1].replace(/\.json$/, "")}.json`
  } catch {
    return null
  }
}

export function GmcScanner() {
  const [url, setUrl] = useState("")
  const [manual, setManual] = useState({ title: "", description: "", price: "", images: "1", productType: "" })
  const [mode, setMode] = useState<"link" | "manual">("link")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<Scanned[]>([])

  const scanLink = async () => {
    setError(null)
    const jsonUrl = productJsonUrl(url)
    if (!jsonUrl) return setError("This is not a product link. Use a Shopify product page link with /products/… in it.")
    setBusy(true)
    try {
      const res = await fetch(jsonUrl)
      if (!res.ok) throw new Error(`The store gave error ${res.status}. Only Shopify stores work here. For other stores, use "Type it in".`)
      const { product: p } = await res.json()
      const input: LiveProductInput = {
        title: p.title || "",
        descriptionText: stripHtml(p.body_html || ""),
        productType: p.product_type || "",
        images: p.images?.length || 0,
        variants: (p.variants || []).map((v: { price: string; compare_at_price: string | null; available?: boolean }) => ({
          price: parseFloat(v.price) || 0,
          compareAt: v.compare_at_price ? parseFloat(v.compare_at_price) : null,
          available: v.available !== false,
        })),
      }
      setResults((r) => [{ input, url: url.trim(), image: p.images?.[0]?.src || null, issues: checkLiveProduct(input) }, ...r])
      setUrl("")
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const scanManual = () => {
    setError(null)
    if (!manual.title.trim()) return setError("Add a title first.")
    const input: LiveProductInput = {
      title: manual.title,
      descriptionText: manual.description,
      productType: manual.productType,
      images: parseInt(manual.images) || 0,
      variants: [{ price: parseFloat(manual.price.replace(",", ".")) || 0, compareAt: null, available: true }],
    }
    setResults((r) => [{ input, url: null, image: null, issues: checkLiveProduct(input) }, ...r])
  }

  const stats = useMemo(() => {
    const critical = results.reduce((a, r) => a + r.issues.filter((i) => i.level === "critical").length, 0)
    const issues = results.reduce((a, r) => a + r.issues.length, 0)
    const ready = results.filter((r) => !r.issues.some((i) => i.level === "critical")).length
    return { critical, issues, ready }
  }, [results])

  const tab = (m: "link" | "manual", label: string) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      className="px-3 py-1 rounded-md text-[11.5px] font-semibold"
      style={{ background: mode === m ? "rgba(10,132,255,0.22)" : "transparent", color: mode === m ? "#cfe6ff" : "var(--text-dim)" }}
    >
      {label}
    </button>
  )

  return (
    <>
      <div className="flex flex-wrap gap-2 mb-3 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
        <Badge tone="grey">{results.length} checked</Badge>
        <Badge tone={stats.critical ? "red" : "grey"}>{stats.critical} must fix</Badge>
        <Badge tone={stats.issues ? "amber" : "grey"}>{stats.issues} issues</Badge>
        <Badge tone={stats.ready ? "green" : "grey"}>{stats.ready} ready to list</Badge>
      </div>
      <Panel className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="inline-flex gap-1 p-0.5 rounded-lg" style={{ background: "rgba(255,255,255,0.04)" }}>
            {tab("link", "Paste a product link")}
            {tab("manual", "Type it in")}
          </div>
          <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            Making a listing in &quot;New listings&quot;? That page runs this check for you. Product already live? See{" "}
            <Link href="/product-actions" className="underline">Product Actions</Link> (shows as Fix listing).
          </div>
        </div>

        {mode === "link" ? (
          <div className="flex gap-2">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && scanLink()}
              className="flex-1 rounded-lg px-3 py-2 text-[12.5px] outline-none"
              style={inputStyle}
              placeholder="https://store.com/products/product-name"
            />
            <Button variant="primary" onClick={scanLink} disabled={busy || !url.trim()}>
              {busy ? "Checking…" : "Check"}
            </Button>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-4">
            <input value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} className="sm:col-span-4 rounded-lg px-3 py-2 text-[12.5px] outline-none" style={inputStyle} placeholder="Title" />
            <textarea value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} rows={3} className="sm:col-span-4 rounded-lg px-3 py-2 text-[12.5px] outline-none" style={inputStyle} placeholder="Description" />
            <input value={manual.price} onChange={(e) => setManual({ ...manual, price: e.target.value })} className="rounded-lg px-3 py-2 text-[12.5px] outline-none" style={inputStyle} placeholder="Price" />
            <input value={manual.images} onChange={(e) => setManual({ ...manual, images: e.target.value })} className="rounded-lg px-3 py-2 text-[12.5px] outline-none" style={inputStyle} placeholder="Number of images" />
            <input value={manual.productType} onChange={(e) => setManual({ ...manual, productType: e.target.value })} className="rounded-lg px-3 py-2 text-[12.5px] outline-none" style={inputStyle} placeholder="Product type (e.g. Dresses)" />
            <Button variant="primary" onClick={scanManual}>
              Check
            </Button>
          </div>
        )}
        {error && (
          <div className="mt-3 -mb-4">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
      </Panel>

      {results.length === 0 ? (
        <EmptyState title="No products checked yet">Paste a product link above to see what Google would flag.</EmptyState>
      ) : (
        <div className="space-y-3">
          {results.map((r, i) => {
            const critical = r.issues.filter((x) => x.level === "critical")
            const tips = r.issues.filter((x) => x.level === "warning")
            return (
              <Panel key={i}>
                <div className="flex items-start gap-3 mb-2">
                  {r.image && <img src={r.image} alt="" className="w-12 h-12 rounded-lg object-cover flex-shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <div className="text-[13.5px] font-semibold truncate" style={{ color: "var(--text)" }}>{r.input.title}</div>
                    <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                      {r.input.title.length} characters · {r.input.images} images · {r.input.variants.length} variants
                      {r.url && (
                        <>
                          {" · "}
                          <a href={safeHref(r.url)} target="_blank" rel="noreferrer" className="underline">open</a>
                        </>
                      )}
                    </div>
                  </div>
                  <Badge tone={critical.length ? "red" : "green"}>
                    {critical.length ? `${critical.length} must fix` : "Ready to list"}
                  </Badge>
                </div>
                {r.issues.length === 0 && <div className="text-[12.5px]" style={{ color: "var(--green)" }}>No issues found.</div>}
                {[...critical, ...tips].map((x, j) => (
                  <div key={j} className="flex gap-2 py-1.5 text-[12.5px]" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                    <span className="w-16 flex-shrink-0 pt-0.5">
                      <Badge tone={x.level === "critical" ? "red" : "amber"}>{x.level === "critical" ? "Must fix" : "Tip"}</Badge>
                    </span>
                    <div className="flex-1">
                      <div style={{ color: "var(--text)" }}>
                        <span style={{ color: "var(--text-dim)" }}>{x.field}: </span>
                        {x.message}
                      </div>
                      <div style={{ color: "var(--text-muted)" }}>Fix: {x.fix}</div>
                      <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>Source: {x.source}</div>
                    </div>
                  </div>
                ))}
              </Panel>
            )
          })}
        </div>
      )}
    </>
  )
}
