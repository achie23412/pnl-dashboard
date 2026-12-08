// Build the reports and post them to the coach's Slack channel, in order: the Main Hub
// (Google stores only) first, then one Day by day P&L image per Google store.
import { buildCoachReport, messageText, postImage, slackConfigured, HUB_KEY } from "@/lib/coach-report"
import { buildHub } from "@/lib/coach-hub"
import { renderStoreImage, renderHubImage } from "@/lib/coach-report-image"

export async function sendCoachReport(): Promise<{ sent: string[]; errors: string[]; skipped?: string }> {
  const cfg = slackConfigured()
  if (!cfg.token || !cfg.channel) return { sent: [], errors: [], skipped: "SLACK_BOT_TOKEN / SLACK_COACH_CHANNEL not set in Vercel" }
  const [report, hub] = await Promise.all([buildCoachReport(), buildHub()])
  const sent: string[] = []
  const errors: string[] = []
  const jobs: { name: string; render: () => Response }[] = [
    { name: HUB_KEY, render: () => renderHubImage(hub) },
    ...report.stores.map((s) => ({ name: s.store, render: () => renderStoreImage(report, s) })),
  ]
  for (const j of jobs) {
    try {
      const png = await j.render().arrayBuffer()
      await postImage(`${report.reportDate} ${j.name}.png`, png, messageText(report.reportDate, j.name))
      sent.push(j.name)
    } catch (e) {
      errors.push(`${j.name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { sent, errors }
}

// Store channels shared with the media buyer: one Day by day P&L image per day for that store.
// The env var holds the Slack channel ID; the PnL Coach Report app must be added to the channel.
const STORE_CHANNELS: { store: string; env: string }[] = [
  { store: "Walsh & Farley", env: "SLACK_WF_CHANNEL" }, // #oak_keano_walsh-and-farley (OAK Media)
]

export async function sendStoreChannelReports(): Promise<{ sent: string[]; errors: string[]; skipped: string[] }> {
  const sent: string[] = []
  const errors: string[] = []
  const skipped: string[] = []
  const todo = STORE_CHANNELS.filter((c) => {
    if (process.env.SLACK_BOT_TOKEN && process.env[c.env]) return true
    skipped.push(`${c.store}: ${c.env} not set in Vercel`)
    return false
  })
  if (!todo.length) return { sent, errors, skipped }
  const report = await buildCoachReport()
  for (const c of todo) {
    const s = report.stores.find((r) => r.store === c.store)
    if (!s) { errors.push(`${c.store}: no data`); continue }
    try {
      const png = await renderStoreImage(report, s).arrayBuffer()
      await postImage(`${report.reportDate} ${c.store}.png`, png, messageText(report.reportDate, c.store), process.env[c.env])
      sent.push(c.store)
    } catch (e) {
      errors.push(`${c.store}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { sent, errors, skipped }
}
