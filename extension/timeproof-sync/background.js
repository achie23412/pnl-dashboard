// Timeproof sync: once a day, open each remembered Timeproof page (your own OnlineJobs.ph login)
// in a minimised window, let onlinejobs.js read it, send it to Team Hub, close the window.
const DASH = "https://pnl-dashboard-rouge-six.vercel.app"
const SYNC_HOUR = 8 // local time
const WAIT_MS = 60000

// storage.local: { key, workers: { [name]: { url, last_ok, last_error, last_result } }, last_run, last_run_error }
const get = (k) => chrome.storage.local.get(k)
const set = (o) => chrome.storage.local.set(o)

function nextRunTime() {
  const d = new Date()
  d.setHours(SYNC_HOUR, 0, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

async function ensureAlarms() {
  const a = await chrome.alarms.get("daily")
  if (!a) chrome.alarms.create("daily", { when: nextRunTime(), periodInMinutes: 1440 })
  // Missed a day (Mac off, Chrome closed)? Catch up shortly after Chrome starts.
  const { last_run } = await get("last_run")
  if (!last_run || Date.now() - last_run > 22 * 3600000) chrome.alarms.create("catchup", { delayInMinutes: 2 })
}
chrome.runtime.onInstalled.addListener(ensureAlarms)
chrome.runtime.onStartup.addListener(ensureAlarms)
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "daily" || a.name === "catchup") runSync() })

async function badge() {
  const { key, workers = {} } = await get(["key", "workers"])
  const errors = Object.values(workers).filter((w) => w.last_error).length
  if (!key) { chrome.action.setBadgeText({ text: "key" }); chrome.action.setBadgeBackgroundColor({ color: "#d97706" }); return }
  if (!Object.keys(workers).length) { chrome.action.setBadgeText({ text: "0" }); chrome.action.setBadgeBackgroundColor({ color: "#d97706" }); return }
  chrome.action.setBadgeText({ text: errors ? "!" : "" })
  chrome.action.setBadgeBackgroundColor({ color: "#dc2626" })
}

async function send(text, url) {
  const { key } = await get("key")
  if (!key) throw new Error("Not connected: open Team Hub on the dashboard once (as Owner)")
  const r = await fetch(`${DASH}/api/timeproof/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ text, url }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || j.error) throw new Error(j.error || `Dashboard answered ${r.status}`)
  return j
}

// Tabs the daily sync opened, waiting for their page text
const waiting = new Map()

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "sync-key" && msg.key) {
    set({ key: msg.key }).then(badge)
    return
  }
  if (msg.type !== "timeproof-page") return
  const tabId = sender.tab && sender.tab.id
  ;(async () => {
    const { workers = {} } = await get("workers")
    const w = workers[msg.worker] || {}
    w.url = msg.url
    try {
      const res = await send(msg.text, msg.url)
      w.last_ok = Date.now()
      w.last_error = null
      w.last_result = `${res.month}: ${res.saved} days, ${Math.floor(res.total_minutes / 60)}h ${res.total_minutes % 60}m${res.warnings && res.warnings.length ? " (check: " + res.warnings[0] + ")" : ""}`
    } catch (e) {
      w.last_error = String(e.message || e)
    }
    workers[msg.worker] = w
    await set({ workers })
    badge()
    if (tabId != null && waiting.has(tabId)) waiting.get(tabId)(true)
  })()
})

function openAndWait(url) {
  return new Promise((resolve) => {
    chrome.windows.create({ url, state: "minimized", focused: false }, (win) => {
      if (!win || !win.tabs || !win.tabs[0]) return resolve({ ok: false, winId: win && win.id })
      const tabId = win.tabs[0].id
      const timer = setTimeout(() => { waiting.delete(tabId); resolve({ ok: false, winId: win.id }) }, WAIT_MS)
      waiting.set(tabId, () => { clearTimeout(timer); waiting.delete(tabId); resolve({ ok: true, winId: win.id }) })
    })
  })
}

let running = false
async function runSync() {
  if (running) return
  running = true
  try {
    const { workers = {} } = await get("workers")
    for (const [name, w] of Object.entries(workers)) {
      if (!w.url) continue
      const { ok, winId } = await openAndWait(w.url)
      if (winId != null) chrome.windows.remove(winId).catch(() => {})
      if (!ok) {
        const cur = (await get("workers")).workers || {}
        if (cur[name]) {
          cur[name].last_error = "Timeproof page didn't load: are you still signed in to OnlineJobs.ph?"
          await set({ workers: cur })
        }
      }
    }
    await set({ last_run: Date.now() })
  } finally {
    running = false
    badge()
  }
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg.type === "run-now") { runSync().then(() => reply({ ok: true })); return true }
  if (msg.type === "forget") {
    get("workers").then(({ workers = {} }) => { delete workers[msg.worker]; return set({ workers }) }).then(badge).then(() => reply({ ok: true }))
    return true
  }
})

badge()
