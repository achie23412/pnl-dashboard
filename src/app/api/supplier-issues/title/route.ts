// USAdrop Issues, "New product title without materials" (owner only): GET ?id= → the title in Shopify now, the suggested
// one and which materials the description still names. Changes nothing in Shopify; Approve does (PATCH ../route.ts).
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { titleIdea } from "@/lib/issue-title"
import type { SupplierIssue } from "@/lib/supplier-issues"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only Keano decides product fixes" }, { status: 403 })
  const { data, error } = await getServiceClient().from("supplier_issues").select("*").eq("id", Number(req.nextUrl.searchParams.get("id")) || 0).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: "Issue not found" }, { status: 404 })
  try {
    return NextResponse.json(await titleIdea(data as SupplierIssue))
  } catch (e) {
    return NextResponse.json({ error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }, { status: 502 })
  }
}
