# Dashboard style guide

One look, one way of working, one voice on every page.

## Look (owner, 19 Dec 2026: "unslop": it must not look AI-made)
- One grey ramp (page #111112, card #19191b, raised #232325), one blue, and colour only where it says something: red = act,
  amber = check, green = good. Costs, counts and normal values are plain text. Use the variables in `globals.css`, no new hex.
- No gradients, glows, blur, hover-lift, coloured boxes around a message, or tiles behind icons. A card is a lighter grey
  with a thin line.
- Never capital-letter labels; sentence case, 12px or bigger. Weights 400 and 500, 600 only inside dense lists.
- Corners: card 16, button and field 8, tag 6. Round only for dots, switches and avatars.
- One light card in the whole dashboard: net profit on Home. Don't add a second one.
- Charts: `STORE_COLORS` / `CHANNEL_COLORS` only (checked for colour-blind readers), no vertical grid lines, dates as
  "19 Dec". Show the store name with `storeLabel()` ("Lumé", not "LUMEGLASSES").
- The rules come from the free "unslop" skill by Damir Sokolovsky (@heydamir, CC BY 4.0), applied to our own pages.

## Page layout
- Page title = the sidebar label exactly; breadcrumb = "Section → Title" (e.g. "Finance → COGS Invoices").
- Every page uses `PageShell` (breadcrumb, title, one-sentence description, up to 5 stat cards, optional `actions` on the right of the title).
- Under the stats: filters in one row (`FilterBar`), then the content in `Panel`s, top to bottom in the order you work.
- No extra wrapper boxes, no custom page padding or `max-w-7xl`. PageShell handles spacing.

## Less text (owner, 17 Dec 2026: "to many text again … one format layout and apply to all")
- A block = short title + at most one short line + the numbers / list / buttons. Use `Section` (inside a panel) or `Panel`.
- Explanations (how it's worked out, rules, steps, "1. click … 2. …") never sit open on the page: put them in `more` of
  `Section`, in `<More>`, or in a button's `title` (hover). The page description opens with "How to use this page".
- Panel subtitles over ~90 characters are cut to one line with "more" by themselves; still keep them short.
- No per-step sub-text in step bars or tabs; the step's job goes in its `title`.

## Every button once, always in the same place (owner, 17 Dec 2026: "all same buttons but different places")
- A list has two rows above it: row 1 = its tabs on the left, tools for the whole list on the right (Sync, Resync,
  Download). Row 2 = `SelectionBar`: pick / Select all / Clear on the left, "N selected" and the actions for the ticked
  rows on the right, main action first, Reject / Delete last.
- No second copy of an action anywhere: no "Approve all" in a banner, a tab row or a tile next to the selection bar.
  Select all + the bar does it.
- Links to the next page: the step bar only (no extra "Product Launch →" buttons or link tiles).
- Filters live only in the filter row (`FilterBar`) above the list. Stat tiles are numbers only: no click-to-filter,
  no links to other pages. A filter that a tile used to do moves into the filter row (once). A tile that only repeats a
  tab's count is left out.
- Page-wide actions sit right of the title (PageShell `actions`). Actions on one row sit on that row, on the right.
- Contextual deep links (open this order in Shopify, open this product's issue, ?store=… links) stay; a plain link to
  another page that the sidebar or step bar already shows goes.

## Controls
- Filters on a list: `FilterSelect` (pick several, Only show / Hide). Single choices: `PillSelect`. Never a native `<select>`.
- Dates: `SingleDatePicker` / the shared date range.
- Buttons: `Button` — `primary` for the one main action of a section, `secondary` for the rest, `danger` for delete/kill, `ghost` for small links like "Clear".
- Status labels: `Badge` — red = must fix / losing money, amber = check, green = good / done, blue = info, grey = no data.
- Messages: `Notice` — error (failed), warning (data may be incomplete), info, success.
- Loading: `Loading` with "Loading <what>…". Empty: `EmptyState` saying why it's empty and what to do.
- Tables: `TH` / `TD` / `ROW_BORDER` from `ui.tsx`. Numbers right-aligned with `tabular-nums`.

## Voice
- Plain, short English. Sentence case everywhere except page titles (those match the sidebar) ("Price suggestions", not "PRICE SUGGESTIONS" or "Price Suggestions" in body text).
- No emoji in the UI.
- Say what it means and what to do: "3 products below breakeven. Lower the bid or draft them." not "Warning!!".
- Errors: "Couldn't load <what>: <reason>." plus the fix if we know it.
- Money in EUR (€) unless the source is USD (COGS, ShipGoods), then say "$" and "USD".
- Dates: "Tue 25 Nov". Counts: "12 products", not "12 Product(s)".
- Every rule or number says where it comes from (Simo, TSA, Ascend SOP, Kevin, ShipGoods, Windsor).
