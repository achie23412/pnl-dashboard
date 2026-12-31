// ShipGoods writes an order's time on the shop's own clock, but labels it "+08:00" (checked against Shopify on 31 Dec 2026:
// 11 orders of Lumé, Walsh & Farley, Carter & Collins and Susan & Allen, same clock time to the second). Read as it is
// labelled, a Lumé order looked 13 hours older than it was, so "waiting over 2 days" came after 35 hours.
// Returns the same clock time with the shop's real offset. An unknown shop or an unreadable time stays as it was.
export function shopTime(written: string, tz: string | undefined): string {
  const m = String(written || "").match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/)
  if (!m || !tz) return written
  const wall = Date.parse(`${m[1]}T${m[2]}Z`)
  if (Number.isNaN(wall)) return written
  // How far this zone is from UTC at that moment; asked twice, because the first guess can be on the other side of a clock change
  const offset = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at)).map((x) => [x.type, x.value]))
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - at
  }
  const min = Math.round(offset(wall - offset(wall)) / 60000)
  const two = (n: number) => String(n).padStart(2, "0")
  return `${m[1]}T${m[2]}${min < 0 ? "-" : "+"}${two(Math.floor(Math.abs(min) / 60))}:${two(Math.abs(min) % 60)}`
}
