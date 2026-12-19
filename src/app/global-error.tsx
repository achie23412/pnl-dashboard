"use client"
// Last safety net: the whole layout crashed (menu included). Plain page with Try again / Reload.
import { useEffect } from "react"
import { reloadOnceForStaleDeploy } from "@/components/SafeBoundary"

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { reloadOnceForStaleDeploy(error) }, [error])
  return (
    <html lang="en" style={{ colorScheme: "dark" }}>
      <body style={{ background: "#000", color: "#f5f5f7", fontFamily: "Inter, system-ui, sans-serif", padding: 40 }}>
        <h2 style={{ fontSize: 18, marginBottom: 8 }}>The dashboard hit a problem</h2>
        <p style={{ color: "#98989d", fontSize: 13, marginBottom: 16 }}>{String(error?.message || error).slice(0, 300)}</p>
        <button onClick={reset} style={{ padding: "8px 14px", borderRadius: 8, background: "#636366", color: "#fff", border: 0, marginRight: 8 }}>Try again</button>
        <button onClick={() => window.location.reload()} style={{ padding: "8px 14px", borderRadius: 8, background: "transparent", color: "#fff", border: "1px solid #444" }}>Reload page</button>
      </body>
    </html>
  )
}
