"use client"
import { useState, FormEvent } from "react"
import { useRouter } from "next/navigation"

export default function LoginPage() {
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const router = useRouter()

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError("")
    setLoading(true)

    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    })

    if (res.ok) {
      // Customer service starts on its own home page; the others on the overview
      const { role } = await res.json().catch(() => ({ role: null }))
      router.push(role === "cs" ? "/inbox-queue" : role === "supplier" ? "/supplier-issues" : "/")
    } else {
      setError("Wrong username or password. Please try again.")
    }
    setLoading(false)
  }

  return (
    // Fixed to the full window so the menu's left margin doesn't push it off-centre
    <main className="fixed inset-0 flex items-center justify-center p-4">
      <div className="page-enter w-full max-w-[380px] text-center">
        <div
          className="mx-auto mb-6 w-16 h-16 rounded-[18px] flex items-center justify-center text-[26px] font-semibold"
          style={{ background: "linear-gradient(180deg, #3a3a3c, #1c1c1e)", color: "#f5f5f7", boxShadow: "0 0 0 0.5px rgba(255,255,255,0.18) inset, 0 10px 30px rgba(0,0,0,0.5)" }}
        >
          D
        </div>
        <h1 className="text-[28px] font-semibold tracking-[-0.025em]">Sign in to Dashboard</h1>
        <p className="text-[15px] mt-1.5 mb-8" style={{ color: "var(--text-muted)" }}>Profit, stores and team in one place.</p>

        <form onSubmit={handleSubmit} className="space-y-3 text-left">
          <input
            type="text"
            aria-label="Username"
            placeholder="Username"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoFocus
            className="w-full px-4 py-3 rounded-xl border text-[15px] outline-none"
              style={{ background: "rgba(118,118,128,0.18)", borderColor: "rgba(255,255,255,0.08)", color: "var(--text)" }}
          />
          <input
            type="password"
            aria-label="Password"
            placeholder="Password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="w-full px-4 py-3 rounded-xl border text-[15px] outline-none"
              style={{ background: "rgba(118,118,128,0.18)", borderColor: "rgba(255,255,255,0.08)", color: "var(--text)" }}
          />

          {error && (
            <p className="text-[13px] text-center pt-1" style={{ color: "var(--red)" }}>
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 py-3 rounded-xl text-[15px] font-medium transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  )
}
