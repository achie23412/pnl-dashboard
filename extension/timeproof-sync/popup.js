const ago = (t) => {
  if (!t) return "never"
  const m = Math.round((Date.now() - t) / 60000)
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)} days ago`
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])

async function render() {
  const { key, workers = {}, last_run } = await chrome.storage.local.get(["key", "workers", "last_run"])
  const status = document.getElementById("status")
  status.innerHTML = key
    ? `<span class="ok">Connected to Team Hub.</span> Last daily sync: ${ago(last_run)}.`
    : `<span class="warn">Not connected yet:</span> open Team Hub on the dashboard once (logged in as Owner).`
  const names = Object.keys(workers).sort()
  document.getElementById("workers").innerHTML = names.length
    ? names.map((n) => {
        const w = workers[n]
        const line = w.last_error ? `<span class="err">${esc(w.last_error)}</span>` : `<span class="ok">${esc(w.last_result || "synced")}</span> · ${ago(w.last_ok)}`
        return `<div class="w"><div class="row"><b>${esc(n)}</b><button class="link" data-forget="${esc(n)}">forget</button></div><div>${line}</div></div>`
      }).join("")
    : `<div class="w warn">No workers yet: open each worker's Timeproof on OnlineJobs.ph once.</div>`
  document.querySelectorAll("[data-forget]").forEach((b) =>
    b.addEventListener("click", () => chrome.runtime.sendMessage({ type: "forget", worker: b.getAttribute("data-forget") }, render)),
  )
}

document.getElementById("run").addEventListener("click", () => {
  const msg = document.getElementById("runmsg")
  msg.textContent = "Syncing… (a minimised window opens per worker)"
  chrome.runtime.sendMessage({ type: "run-now" }, () => { msg.textContent = "Done"; render() })
})
render()
