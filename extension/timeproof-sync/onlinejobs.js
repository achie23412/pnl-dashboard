// Runs on OnlineJobs.ph pages. When the page is a worker's Timeproof calendar ("<Name>'s Timeproof"
// with hours on it), it hands the page text to the extension, the same text Cmd+A / Cmd+C copies.
// The extension remembers the page for the daily sync and sends the hours to Team Hub.
(function () {
  let sent = false
  function check() {
    if (sent || !document.body) return sent
    const text = document.body.innerText || ""
    const m = text.match(/^(.+?)['’]s\s+timeproof\s*$/im)
    if (!m || !/\b\d{1,3}:\d{2}\b/.test(text)) return false
    sent = true
    chrome.runtime.sendMessage({ type: "timeproof-page", url: location.href, worker: m[1].trim(), text })
    return true
  }
  if (!check()) {
    // The calendar can load after the page itself
    const obs = new MutationObserver(() => { if (check()) obs.disconnect() })
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
    setTimeout(() => { obs.disconnect(); check() }, 30000)
  }
})()
