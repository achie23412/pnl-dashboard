"use client"
// Any page that crashes shows this instead of a blank "Application error" screen; the menu stays (owner, 11 Dec 2026)
import { useEffect } from "react"
import { ErrorCard, reloadOnceForStaleDeploy } from "@/components/SafeBoundary"

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { reloadOnceForStaleDeploy(error); console.error("[page error]", error) }, [error])
  return <div className="px-4 md:px-8 py-8 max-w-[900px]"><ErrorCard error={error} label="This page" onRetry={reset} /></div>
}
