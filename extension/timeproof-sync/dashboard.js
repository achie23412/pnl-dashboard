// Runs on the P&L dashboard. On Team Hub (logged in as Owner) the page carries the sync key in
// a hidden element; this hands it to the extension so nobody has to copy or type it.
(function () {
  let done = false
  function grab() {
    if (done) return true
    const el = document.querySelector("[data-timeproof-sync-key]")
    const key = el && el.getAttribute("data-timeproof-sync-key")
    if (!key) return false
    done = true
    chrome.runtime.sendMessage({ type: "sync-key", key })
    return true
  }
  if (!grab()) {
    const obs = new MutationObserver(() => { if (grab()) obs.disconnect() })
    obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true })
    setTimeout(() => obs.disconnect(), 60000)
  }
})()
