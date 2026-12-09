import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// The commit of the deploy that is live right now (UpdateWatcher reloads tabs running an older one)
export function GET() {
  return NextResponse.json({ sha: process.env.VERCEL_GIT_COMMIT_SHA || "dev" }, { headers: { "Cache-Control": "no-store" } })
}
