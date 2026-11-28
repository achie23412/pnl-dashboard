// Public privacy page for the dashboard's Google sign-in (Google Auth Platform needs a public
// privacy policy link before the app can be set to "In production"). Lives under /api/auth because
// that path is public; everything else on the dashboard needs a login.
import { NextResponse } from "next/server"

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PNL Dashboard: privacy</title>
<style>body{font:15px/1.6 system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 16px;color:#1f2937}h1{font-size:22px}h2{font-size:16px;margin-top:24px}</style></head><body>
<h1>PNL Dashboard: privacy</h1>
<p>PNL Dashboard is a private, internal reporting tool for the owner's own online stores. It is not offered to the public.</p>
<h2>Google Ads data</h2>
<p>When the owner connects Google Ads, the dashboard gets read-only access to the owner's own Google Ads accounts. It reads only reporting figures: cost, clicks and impressions per account, per day and hour. It never creates, changes, pauses or deletes anything in Google Ads.</p>
<h2>What is stored</h2>
<p>The Google sign-in token is stored server-side in the dashboard's database and is never shown in the browser. Daily ad spend totals are stored to calculate profit. No personal data of Google users is collected, sold or shared with anyone.</p>
<h2>Removing access</h2>
<p>Access can be removed at any time at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>. The stored token then stops working.</p>
<h2>Contact</h2>
<p>Questions: use the support email shown on the Google sign-in screen.</p>
</body></html>`

export function GET() {
  return new NextResponse(HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } })
}
