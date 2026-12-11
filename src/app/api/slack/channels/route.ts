import { NextResponse } from "next/server"
import { checkChannels } from "@/lib/slack-channels"

export const dynamic = "force-dynamic"

// Which supplier/team Slack channels the bot (PnL Coach Report app) is in, and which it's missing from
export async function GET() {
  return NextResponse.json(await checkChannels())
}
