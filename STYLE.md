# Dashboard style guide

One look, one way of working, one voice on every page.

## Look (owner, 19 Dec 2026: "this from before was way better")
- The look stays: near-black page with a soft blue light, rounded glass cards, the light-blue net profit card, tinted change
  pills, coloured numbers (ROAS and refund rate green, COGS orange), and the menu with the D tile, blue icons, blue active row
  and the stores / updates box. A flat grey version was tried on 19 Dec and turned down: don't restyle without showing it first.
- New parts use the same blocks and colours. Show store names with `storeLabel()` ("Lumé", not "LUMEGLASSES").
- Calm (owner, 19 Dec 2026: "even more calm, clear", approved from before/after pictures):
  - Warnings on Home are one `.attention` card, one line each with a coloured dot; the reason opens with "Why?". No red or
    orange filled boxes. The numbers come before everything else.
  - A number is shown once per page. Big amounts in whole euros, cents on hover (`exact` on `StatTile`); AOV keeps its cents.
  - In a table, colour is only for what needs a look: ROAS, net profit, COGS over 35%, refunds over 5%. The rest is grey or white.
  - Headings in normal letters. Small grey text uses `--text-dim` / `--text-muted`, never darker.
- The same calm look on every page (owner, 19 Dec 2026: "fix full dashboard", "Put it live" after before/after pictures):
  - No coloured boxes, borders or row tints around normal text. A quiet box = `.callout`; a message = `Notice`, where only the
    icon has a colour; a list of warnings = plain lines with a coloured dot.
  - One coloured label per row at most, the one that says what to do. Type, store, age and tier are plain grey text.
    Exception: the reason labels on Product Launch are always green (good), orange (careful) or red (bad), never grey (owner,
    20 Dec 2026).
  - Tabs = `SlidingTabs` with the count behind the name. A white chosen button switches in one step (white + dark text on the
    same button): no sliding pill, no colour fade (owner, 20 Dec 2026). Small choices in a row = `.chip`. Product steps = `ResearchFlow`.
  - Long parts that are only needed sometimes start closed: `FoldPanel` (its own card), `FoldLine` (a line inside a card), or
    "More" in the row. Never the browser's own `<details>` triangle.
  - Numbers at the top of a page: a row of number boxes (PageShell `stats`). Only pages where one number leads the day's
    work show them in the one blue card, `HeroCard`: To-do, Product Launch, Product Actions and Ready for Quotation
    (PageShell `hero`; `progress` adds a ring that fills as the day's work gets done). Not on every page (owner, 20 Dec
    2026: "i dont [like] the blue boxes on all some its not neccersary"; Daily Report went back to its number boxes the
    same night: "change it to the old one again"). One blue card per page, never a second row of number boxes under it.
    Home keeps its own approved card (KPICards).
  - Ticks: `PickBox` (square, blue) = choose this row; `PickLine` = a tick box with its text (form options);
    `CheckCircle` (round, green) = done. Never a native checkbox, never the browser's own `<select>` (use `PillSelect`).
  - A row in a list: photo 44 px, title, small line under it, price or euros on the right, then quiet icon buttons (`.row-icon`,
    always with a `title` and `aria-label`). The same reason on many rows is said once above the list, with the number.
  - A long value (a reason, a name) is shown smaller in its tile by itself; keep the first number short.
  - Movement (`components/motion.tsx`) is our own code, short, and off when the device asks for less movement. No code or
    packages copied from other sites.

## Tables and phone (owner, 19 Dec 2026)
- Store names, dates and codes never break over lines (`whitespace-nowrap`). Long product names and emails are cut, full on hover.
- Many columns: `.table-tight`. Too many still: put the store under the product name before adding sideways scrolling.
- A table always sits in an `overflow-x-auto` box, so only the table scrolls on a phone, never the page.
- On a phone: header buttons wrap, buttons of a row go under its text, long step texts use `.table-stack`.
- Check a changed page at 390 px and 1440 px wide: nothing sticks out on the right.

## Page layout
- Page title = the sidebar label exactly; breadcrumb = "Section → Title" (e.g. "Finance → COGS Invoices").
- Every page uses `PageShell` (breadcrumb, title, one-sentence description, its numbers as `stats` (shown in the blue card, put the most important first), optional `actions` on the right of the title).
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
- Filters live only in the filter row (`FilterBar`) above the list; one store or all stores can be `SlidingTabs` in that place. Stat tiles are numbers only: no click-to-filter,
  no links to other pages. On the Daily Report every number (tile or cell) opens the exact rows behind it, `NumberDetail`
  (owner, 23 Dec 2026: "make everything clickable"); the total of those rows is the number that was clicked. A filter that a tile used to do moves into the filter row (once). A tile that only repeats a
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
- Plain, short English. Sentence case everywhere except page titles (those match the sidebar) ("Price suggestions", not "PRICE SUGGESTIONS" or "Price Suggestions" in body text). Small uppercase labels only via `SectionLabel` / `TH`.
- No emoji in the UI.
- Say what it means and what to do: "3 products below breakeven. Lower the bid or draft them." not "Warning!!".
- Errors: "Couldn't load <what>: <reason>." plus the fix if we know it.
- Money in EUR (€) unless the source is USD (COGS, ShipGoods), then say "$" and "USD".
- Dates: "Tue 25 Nov". Counts: "12 products", not "12 Product(s)".
- Every rule or number says where it comes from (Simo, TSA, Ascend SOP, Kevin, ShipGoods, Windsor).
