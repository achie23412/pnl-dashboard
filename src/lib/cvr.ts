// CVR = orders ÷ visits by real people. Only orders of a store day that has visits count: a day whose visits aren't in
// yet has no visits below the line, so its orders made CVR too high (audit, 22 Dec 2026). Home's CVR card already did
// this; Home's Day by day table and the Daily Report use the same rule now.
type StoreDay = { store: string; date: string }

export const visitDays = (sessions: StoreDay[]): Set<string> => new Set(sessions.map((r) => `${r.store}|${r.date}`))

export const ordersWithVisits = (rev: (StoreDay & { orders: number })[], days: Set<string>): number =>
  rev.reduce((s, r) => s + (days.has(`${r.store}|${r.date}`) ? r.orders : 0), 0)
