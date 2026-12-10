// The short "what is this page" box at the top of every page: what it's for, what to do, and when.
// Keyed by the page's path. Keep each line short and in simple words.
// Full guides follow coach Kevin's Dashboard Guide: What it is for · How to use it · What to look out for ·
// How it connects. The extra fields are optional, so short guides still work.
export type PageGuide = {
  what: string // what the page is for (one or two sentences)
  steps: string[] // how to use it, in order
  when: string // how often / when to open it
  who?: string // who uses it
  parts?: { title: string; steps: string[] }[] // a tab or part of the page, with its own steps
  watch?: string[] // what to look out for
  connects?: { label: string; href: string; why: string }[] // how it connects to other pages
  // Pictures of the page with red numbers on it, like Kevin's guide: screen 1 = top of the page, screen 2 =
  // scrolled down. Each mark is a step number placed at x/y in % of the picture. Pictures live in
  // public/guides/ (behind the login like every page).
  shots?: { src: string; caption: string; marks: { n: number; x: number; y: number }[] }[]
}

export const PAGE_GUIDES: Record<string, PageGuide> = {
  // ---- Home ----
  "/": {
    what: "The overview of all stores in one place: net profit, revenue, ad spend, ROAS, refunds and COGS, plus the one to-do to do first. Start every morning here.",
    steps: [
      "Read the Next best action box at the top. It is the most urgent open to-do. Click Fix → to open the page where you fix it, or Done when it's handled. \"See all\" opens the full To-do list.",
      "Pick the period: Today, 7d, 30d (the default), 90d or 1Y. The date picker also has Yesterday, Last 14 days, This month, Last month, All time and your own dates.",
      "Pick one store in the store tabs, or leave it on Overall for all stores.",
      "Read the Net profit card first, then Revenue, Ad spend, AOV, ROAS, Refund rate, CVR and COGS. The small pill is the change against the same number of days before. Click a card to open the page behind it.",
      "In the Trend chart, switch between Net profit, Revenue and Ad spend. The dotted line is the period before. The row under the chart splits the number per store (or into its parts when one store is picked).",
      "If a coloured ROAS bar shows (\"ROAS down …%\"), click Why? to see what changed and what to do. Click ✕ to hide it for today.",
      "Under Compare stores, see which store makes or loses money.",
      "In Day by day, look for days where ROAS drops below BE ROAS or refunds jump. It shows the last 7 days; click \"Show N more days\" for the rest.",
    ],
    parts: [
      {
        title: "The cards",
        steps: [
          "Net profit: revenue − refunds − ad spend − COGS − fees. Click it to open Profit & Loss.",
          "ROAS: green at or above break-even (shown under it), orange between 1x and break-even, red below 1x. Click it to open Google Ads Scaling.",
          "Refund rate: green up to 3%, orange up to 5%, red above 5%. The target is under 5%. Click it to open Refunds.",
          "CVR: orders ÷ visits by real people (bots not counted). \"—\" means Shopify visits aren't in yet.",
          "COGS: green \"ShipGoods\" means real supplier costs for every day. Orange \"Partial\" or red \"Estimated\" means some or all days use the store's average cost per order (\"~€… est.\"). Click it to open Supplier Costs.",
        ],
      },
      {
        title: "Boxes that can show at the top",
        steps: [
          "Orange \"ShipGoods billed differently from the quote\": items were billed above or below their quote. COGS here use the quote. Click Message supplier → (opens COGS Invoices).",
          "\"Peak starting\": a clothing type is starting its season (Rising or Peak soon). Click Open Seasons for the details.",
          "Blue box with How to fix: you came here from a to-do. Click Fix it → to pick that store for you.",
          "Orange \"Could not get today's ECB exchange rates\": backup rates are used, so amounts can be a little off.",
        ],
      },
      {
        title: "The ROAS bars",
        steps: [
          "A bar shows when a store's ROAS over the last 3 full days is 30% or more below the 7 days before, with at least €30 spend in those 3 days.",
          "Red: below break-even, losing money. Orange: close to break-even (less than 20% above it). Grey: dropped, but still profitable.",
          "The bars ignore the period you picked. They always look at the last 10 full days.",
        ],
      },
    ],
    watch: [
      "Today is still running. A range that includes today compares only the full days (the label says \"(full days)\"). Today's row in Day by day is faded and marked Live.",
      "The Fees (profit sheet) switch is on by default. Switched off, profit leaves out the transaction fee and the media buyer fee, so it looks higher than it is.",
      "\"Some COGS are estimated\" at the bottom means real supplier costs are missing for some days. The store average is used, so profit can still move.",
      "ROAS alone is not profit. A store can have a fine ROAS and still lose money on refunds and COGS. Check Net profit and Profit & Loss.",
      "Day by day colours ROAS by fixed steps (green 2.5x+, orange 1x+, red below 1x). Compare it with the BE ROAS column: that one is green when the day was above break-even.",
      "All amounts are in EUR, converted at each day's ECB rate. The last data refresh time is under the greeting.",
    ],
    connects: [
      { label: "To-do", href: "/todos", why: "the full list behind Next best action" },
      { label: "Daily Report", href: "/daily-report", why: "the same numbers per store for one day" },
      { label: "Profit & Loss", href: "/profit-loss", why: "where the profit comes from and goes to" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "what to do when ROAS drops" },
      { label: "Seasons", href: "/season-board", why: "the details behind \"Peak starting\"" },
    ],
    shots: [
      {
        src: "/guides/home-1.jpg",
        caption: "Home, top of the page.",
        marks: [{ n: 1, x: 2.6, y: 24 }, { n: 2, x: 79.8, y: 12 }, { n: 3, x: 1.6, y: 49.2 }, { n: 4, x: 2.4, y: 60.6 }],
      },
      {
        src: "/guides/home-2.jpg",
        caption: "Home, scrolled down.",
        marks: [{ n: 5, x: 4.7, y: 10.5 }, { n: 7, x: 1.3, y: 71.1 }],
      },
    ],
    when: "Every morning",
    who: "Owner",
  },
  "/todos": {
    what: "Everything that needs doing today, in one list. The must-dos come from our numbers, the SOPs, the Calendar and the other pages. Your own tasks sit next to them.",
    steps: [
      "Check the count at the top right: \"Must-dos left: N\" in red, or \"All must-dos done\" in green.",
      "Start at the top of Must do. Urgent ones have a red line on the left and come first.",
      "Click a must-do to see Why, Fix and Rule (where the rule comes from).",
      "Click Fix → to open the page where you fix it. A row that groups several products or stores opens a list, and each item has its own Fix →.",
      "Tick the box when it's done. Ticking a grouped row ticks every item in it.",
      "Wait for \"Checking refunds, disputes, supplier costs, orders, stock and inbox…\" to go away. Those must-dos load a little later.",
      "Under My tasks, type a task, pick a date and a Store if you want, and click Add (or press Enter).",
      "Tick your task when it's done, or click ✕ to delete it. \"Show done\" shows the ticked ones.",
    ],
    watch: [
      "The list is made fresh every day (Amsterdam time). Most must-dos are for today only: if the problem is still there tomorrow, it comes back.",
      "The same issue in several stores is one row, with the stores next to it (for example W&F · C&C · S&A).",
      "\"Could not check (did not load): …\" means some pages didn't answer. Those must-dos are missing, not done.",
      "Only 8 must-dos show at first. Click \"Show N more\" to see the rest.",
      "A task with a later date shows \"Due …\" in blue and also appears on the Calendar. Red \"Overdue\" means its date has passed.",
      "If a tick jumps back, it was not saved (for example, the coach login can only view).",
      "\"Search 5 keywords for competitors\" ticks itself off after 5 searches on Find Competitors.",
    ],
    connects: [
      { label: "Home", href: "/", why: "Next best action is the first open must-do from this list" },
      { label: "Calendar", href: "/calendar", why: "the same list, next to the dates; dated tasks show there" },
      { label: "Find Competitors", href: "/keyword-maker", why: "where the daily keyword searches are done" },
      { label: "Workflows", href: "/workflows", why: "the team tasks behind many must-dos" },
    ],
    shots: [
      {
        src: "/guides/todos-1.jpg",
        caption: "To-do, top of the page.",
        marks: [{ n: 1, x: 90.1, y: 20.8 }, { n: 2, x: 2.0, y: 24.1 }, { n: 3, x: 5.5, y: 30.1 }, { n: 4, x: 45.4, y: 30.1 }, { n: 5, x: 3.1, y: 34.1 }, { n: 6, x: 2.0, y: 26.8 }, { n: 7, x: 50.2, y: 27.6 }, { n: 8, x: 50.6, y: 32.4 }],
      },
    ],
    when: "Every morning, and during the day",
    who: "Owner",
  },
  "/daily-report": {
    what: "Profit per store for one day or a date range: revenue, orders, ad spend, COGS, refunds, fees and profit, plus the ad results per platform. Use it to see which store made or lost money.",
    steps: [
      "The page opens on Today. Use ← and → to step a day back or forward (a range moves by its own length), or pick dates in the date picker. Today jumps back to today.",
      "Use the Store filter to show only some stores, or to leave some out. The choice is remembered in this browser.",
      "Check the store clocks. Each store shows its market and local time. Green \"Today\" means the picked day is that store's today; amber \"Still …\" means that store hasn't reached the picked day yet.",
      "Read the tiles: Revenue, Orders, AOV, Ad spend, ROAS (with break-even) and Profit. Click a tile to jump to the store table (Ad spend jumps to Ad results).",
      "Read each store row from left to right. Compare ROAS with BE ROAS: the small green or red line says how far above or below break-even the store is.",
      "Check the COGS colour: green means every order has its real supplier cost, orange means some orders aren't billed yet. Hover it to see how many.",
      "Scroll to Ad results for spend, clicks, impressions, CTR and CPC per store and platform (Google, Meta, TikTok).",
      "A store below break-even? Open Google Ads Scaling or Product Performance to find the cause.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "ROAS: green 2.5x and up, orange 1.5x to 2.5x, red below 1.5x.",
          "BE ROAS: the ROAS where the day's profit is €0 (before refunds): (1 + media buyer fee %) ÷ (1 − COGS % − transaction fee %).",
          "CVR: orders ÷ visits by real people (bots left out). \"sess.\" is the number of visits.",
          "COGS %: red above 35%, orange above 25% or when orders are still unbilled.",
          "Fees: transaction fee (% of revenue) + media buyer fee (% of ad spend, from its start date on Store Settings). The small line splits it into txn and MB.",
          "Profit = revenue − refunds − ad spend − COGS − fees. Profit % = profit ÷ revenue.",
          "Ad results: CTR green from 2%, orange under 1%. CPC green at €0.50 or less, red above €1.",
        ],
      },
    ],
    watch: [
      "Today is not over. Judge a store on a finished day: press ← once.",
      "Days follow each store's own time zone. In the Amsterdam morning a US store is still on yesterday; its row is faded and says \"(day not over)\".",
      "Orders the supplier hasn't billed yet count as €0 COGS here (no estimate), so profit looks too high until they're billed. Home fills them in at the store average, so Home's profit can be lower for the same day.",
      "Ranges longer than 31 days use the saved daily COGS instead of the cost per order. Ad results show at most the last 92 days.",
      "The Notes box is saved in this browser only. Someone else on another computer won't see it.",
      "\"No data\" for a day means the numbers aren't in yet. The data refreshes every hour and the open page reloads by itself.",
    ],
    connects: [
      { label: "Home", href: "/", why: "the same numbers over a period, with trends" },
      { label: "Profit & Loss", href: "/profit-loss", why: "profit over longer periods" },
      { label: "Product Performance", href: "/product-performance", why: "which products earn or burn the ad money" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "what to do with a store below break-even" },
      { label: "Store Settings", href: "/store-settings", why: "the media buyer fee start date used in Fees" },
    ],
    shots: [
      {
        src: "/guides/daily-report-1.jpg",
        caption: "Daily Report, top of the page.",
        marks: [{ n: 1, x: 82.6, y: 9.8 }, { n: 2, x: 1.8, y: 57.5 }, { n: 3, x: 1.7, y: 62.6 }, { n: 4, x: 2.4, y: 36.2 }, { n: 5, x: 48.6, y: 68.4 }, { n: 6, x: 65.4, y: 68.4 }, { n: 8, x: 20.6, y: 54.3 }],
      },
      {
        src: "/guides/daily-report-2.jpg",
        caption: "Daily Report, scrolled down.",
        marks: [{ n: 7, x: 4.7, y: 32.9 }],
      },
    ],
    when: "Every morning",
    who: "Owner",
  },
  "/real-results": {
    what: "Coach Kevin's Real Result Sheet for one month: income per store minus every real bill, sorted into departments, checked against the target model, with the goals for next month.",
    steps: [
      "Pick the month in Month. The current month opens first.",
      "Check Income. The Dashboard column is Shopify revenue after discounts. Leave Amount used empty to use it, or type the real amount.",
      "Go through the department boxes. On lines with \"Use dashboard\" (ad spend, cost of goods, refunds, payment fees, media buyer), tick it to use the dashboard number, or untick it and type what you really paid.",
      "Add every other bill in Add a bill: type the name and amount, then click Add. \"Goes to: …\" shows the department it lands in.",
      "Type several amounts in one field with + (for example 139,88 + 141,36). Use the menu on a line to move it to another department, ✕ to delete it.",
      "Read the tiles: Total income, Total outcome, Result and Result %.",
      "Check Target model. The line marked \"Furthest off\" is where next month's goal goes.",
      "Fill in Last month's goals (Fixed? Yes, Partly or No) and add Goals for next month.",
      "Press Save month. Amber \"Not saved yet\" means you have changes that aren't saved.",
    ],
    parts: [
      {
        title: "Target model and ROAS",
        steps: [
          "Targets are a share of income: Overhead (everything except ads and goods), Ad spend and Cost of goods. A new month starts with last month's targets (first time: 15%, 48% and 22%).",
          "Green means the line is at or under its target, red means above it.",
          "Target ROAS = 1 ÷ the ad spend share. ROAS and check shows ROAS for all stores, the Google stores and Lumé and Blinky, green when it reaches the target.",
          "\"Check\" lists bills that look like they belong in another department. Click Move to put them there.",
        ],
      },
    ],
    watch: [
      "Only the Owner can edit and save. Everyone else sees \"View only\".",
      "Picking stores in Stores shows part of the month and turns editing off. Shared bills (team, software, coaching) are split by income share.",
      "A new month copies last month's bill names, not the amounts. Fill them in again.",
      "Goals for next month move to next month's \"Last month's goals\" by themselves.",
      "A red border on an amount means it couldn't be read. Check the commas and dots.",
      "Fill it in after the month is over. The dashboard numbers for a running month still change.",
    ],
    connects: [
      { label: "Profit & Loss", href: "/profit-loss", why: "the dashboard's own profit per store" },
      { label: "Store Settings", href: "/store-settings", why: "the media buyer fee the dashboard line uses" },
      { label: "Supplier Costs", href: "/supplier-costs", why: "where the cost of goods comes from" },
      { label: "Cashflow & Balance", href: "/cashflow", why: "the money in and out of the bank" },
    ],
    shots: [
      {
        src: "/guides/real-results-1.jpg",
        caption: "Real Results, top of the page.",
        marks: [{ n: 1, x: 1.7, y: 27.8 }, { n: 2, x: 4.7, y: 60.3 }, { n: 6, x: 4.7, y: 41.7 }, { n: 7, x: 57.3, y: 83.9 }, { n: 9, x: 92.6, y: 9.7 }],
      },
      {
        src: "/guides/real-results-2.jpg",
        caption: "Real Results, scrolled down.",
        marks: [{ n: 3, x: 3.2, y: 79 }, { n: 4, x: 2.4, y: 61.5 }, { n: 5, x: 79.8, y: 68.6 }],
      },
    ],
    when: "Once a month, in the first week of the next month",
    who: "Owner",
  },
  "/coach-report": {
    what: "The daily Profit & Loss image the dashboard posts to Slack: yesterday for all Google stores to the coach's channel, and the Walsh & Farley image to the OAK Media channel. Open it to check the post went out, or to send it by hand.",
    steps: [
      "Read the line under each image: green \"✓ Sent\" with the time, \"Sending…\", \"Not sent yet today\", or red \"✗ Failed\" with the try number and the error.",
      "Check the image: yesterday's profit, where each euro of revenue went, totals vs the day before, one row per store, the total and month to date.",
      "Not sent or failed? Click Send to Slack now and confirm. It posts to the coach's channel.",
      "For the OAK Media channel, click Send W&F to OAK Media now and confirm.",
      "Read the result at the top: \"Sent: …\" or \"Failed: …\".",
    ],
    watch: [
      "The automatic post runs between 09:00 and 10:00 Amsterdam time, after the hourly data refresh. It skips what was already sent today, so sending by hand doesn't post it twice.",
      "Both buttons post to a real Slack channel straight away. Only use them when the automatic post didn't go out.",
      "\"Slack is not connected yet\" means a setting is missing in Vercel (SLACK_BOT_TOKEN or SLACK_COACH_CHANNEL). Nothing is posted until it's added.",
      "\"The Walsh & Farley post to OAK Media is off\" means SLACK_WF_CHANNEL is missing in Vercel.",
      "A number in the image looks wrong? Check the same day on Daily Report.",
    ],
    connects: [
      { label: "Daily Report", href: "/daily-report", why: "the same numbers per store, to check the image" },
      { label: "Workflows", href: "/workflows", why: "the Slack channels and what goes in them" },
      { label: "To-do", href: "/todos", why: "\"Send P&L to coach\" is on the daily list" },
    ],
    shots: [
      {
        src: "/guides/coach-report-1.jpg",
        caption: "Coach Report, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 41.6 }, { n: 2, x: 4.8, y: 50.8 }, { n: 3, x: 89.0, y: 9.7 }, { n: 4, x: 75.3, y: 9.7 }],
      },
    ],
    when: "Only if the 09:00 post failed",
    who: "Owner",
  },
  "/calendar": {
    what: "What to do and when: must-do deadlines, sale peaks, last shipping dates, season markers and work to start early, with the same to-do list as the To-do page.",
    steps: [
      "Read the legend: Must-do (red), Sale / peak (green), Prepare early (blue), Shipping (orange), Season (grey), Launch (light blue) and My task.",
      "Work through the To-do box first. It's the same list as the To-do page, with today's calendar events and the must-do deadlines of the next 2 days.",
      "Look at the month. Today has a blue border. Each day shows 2 events; \"+N more\" means there are more.",
      "Click a day with events to see all of them with their notes. Close shuts it.",
      "Use ← Previous and Next → to change the month.",
      "Read Coming up at the bottom: every event from today on. The badge is red within 3 days and amber within 7 days.",
      "To add an event, click Add event. Fill in Date, Name and Type (Store and Note are optional) and click Add event.",
      "To delete an event you added, open its day and click Delete. Only events marked \"Added by us\" can be deleted.",
    ],
    watch: [
      "Dated tasks from My tasks show on the calendar as My task (☐ open, ✓ done). Add those in the To-do box, not with Add event.",
      "Built-in dates and the season keyword tasks (\"List … season keywords\", \"Push budget on … season keywords\") come from the dashboard and can't be deleted.",
      "Season keyword tasks stay on the to-do list for their whole month until you tick them.",
      "Must-do and Shipping events are urgent on the to-do list.",
      "Store is free text (for example WF, CC, SA). Write it the same way every time.",
      "Past days are faded.",
    ],
    connects: [
      { label: "To-do", href: "/todos", why: "the same list, without the calendar" },
      { label: "Seasons", href: "/season-board", why: "where the season keyword tasks come from" },
      { label: "Home", href: "/", why: "Next best action shows the first open must-do" },
    ],
    shots: [
      {
        src: "/guides/calendar-1.jpg",
        caption: "Calendar, top of the page.",
        marks: [{ n: 1, x: 1.3, y: 25.4 }, { n: 2, x: 2.2, y: 31.5 }, { n: 7, x: 92.0, y: 9.7 }],
      },
      {
        src: "/guides/calendar-2.jpg",
        caption: "Calendar, scrolled down.",
        marks: [{ n: 3, x: 42.7, y: 27.2 }, { n: 4, x: 2.4, y: 35 }, { n: 5, x: 2.3, y: 10.5 }, { n: 6, x: 2.0, y: 63.1 }],
      },
    ],
    when: "Every Monday, and when planning",
    who: "Owner",
  },

  // ---- Front end ----
  "/competitors": {
    what: "Step 1 of 5 in product research: who we watch. Every Google dropshipping competitor we follow, with their visitors, growth, ads, Trustpilot reviews and best-sellers. Product Ideas scans these stores every morning, so the more good stores here, the better the ideas.",
    steps: [
      "Check the TrendTrack sync line at the top. Green: most stores have last month's numbers. Orange: TrendTrack is still updating, and the page checks again by itself.",
      "Click a tile to see only those stores: Scaling, Watching or Fast growers (30K+ visits a month, up from under 10K or doubled). Click it again to see all.",
      "Click the Visits / month pills to see only stores of one size. You can pick more than one.",
      "Search, or filter by Status, Country, Visits, Niche or CSS. Sort with Sort, or click a column header (click again to flip high → low / low → high).",
      "Read a row from left to right: visits last month and the month before, MoM % (green is growing), Ads, Products, Keywords, TP (stars · reviews) and Revenue.",
      "Click the Coverage button (for example 3/10) to open the store's best-sellers.",
      "Click Find matches in my products. Check each match, then click Check when it's right. Click the pill to switch Not covered → Partly → Covered.",
      "Set the store's status on the right: new, watching, scaling or dead.",
      "Found a new store? Click Add competitor, type the domain and the niche, and click Add.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Visits: the last full month, from TrendTrack. Grey means TrendTrack doesn't have the new month for this store yet.",
          "MoM %: the change between the last two months.",
          "CSS: the Shopping partner on their Google ads (the name after \"By\" or \"Van\"). \"—\" means not found on any CSS site we checked.",
          "Keywords: how many Find Competitors keywords this store sells. Click it to see them.",
          "TP: Trustpilot stars and number of reviews. Click it to open their Trustpilot page.",
          "Revenue: TrendTrack's guess in USD, shown in EUR at today's rate.",
        ],
      },
      {
        title: "Are competitors getting more visitors? (bottom of the page)",
        steps: [
          "Pick the Market above the table.",
          "Each row is a clothing type: the total monthly visitors of our competitors that sell it.",
          "Going up (20%+ in a month) means its season is starting: open Seasons to see what our stores should add.",
          "Read TrendTrack now gets the latest numbers. It also runs by itself every morning.",
        ],
      },
    ],
    watch: [
      "Visits and revenue are estimates. Compare stores with each other; don't treat the number as exact.",
      "Add every fashion store you find. There is no minimum for visits or reviews. Leave out big marketplaces, affiliate brands (like Miinto), eBay sellers and non-fashion stores.",
      "Only click Refresh from TrendTrack when you need new numbers now. From the 1st of the month it checks by itself every morning until the new month is in, then once a week.",
      "\"No best-sellers saved yet\" means the store was never scanned. Scan it on Product Ideas first, then Find matches works.",
      "A match is a guess until someone clicks Check.",
      "Removing a store can't be undone. Only remove a store when the owner asks.",
    ],
    connects: [
      { label: "Find Competitors", href: "/keyword-maker", why: "find new stores to add here" },
      { label: "Product Ideas", href: "/opportunities?fast=1", why: "products the fast growers sell that we don't" },
      { label: "Seasons", href: "/season-board", why: "what our stores should add when a clothing type starts its season" },
      { label: "Product Importer", href: "/product-importer", why: "import a competitor product you want to sell (or keep it under Saved for later on Product Ideas)" },
    ],
    shots: [
      {
        src: "/guides/competitors-1.jpg",
        caption: "Competitors, top of the page.",
        marks: [{ n: 1, x: 1.7, y: 56.3 }, { n: 2, x: 21.9, y: 39.7 }, { n: 3, x: 0.9, y: 60.8 }, { n: 4, x: 1.6, y: 65.1 }, { n: 5, x: 2.0, y: 74.5 }, { n: 6, x: 84.5, y: 88.3 }, { n: 8, x: 89.6, y: 75.5 }, { n: 9, x: 89.7, y: 9.7 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/keyword-maker": {
    what: "Step 2 of 5 in product research: find more stores. It lists the fashion keywords people search for and shows how many of our tracked competitors sell each one. When too few do, there are stores out there we haven't found yet. Stores you add go to Competitors.",
    steps: [
      "Pick the market at the top right, for example United States or United Kingdom.",
      "Start on Research first (the default). It puts the keywords we need most on top: our competitors sell it or something like it, but fewer stores than we want. \"Today #1\" and \"Today #2\" are today's picks.",
      "Click a tile to change the list: Not covered yet, Rising now, We don't sell yet or Searched. Click it again to go back.",
      "Filter by a word, or change Show and Sort. Click a column header to sort high → low; click again for low → high.",
      "Click Shopping, Shopify stores or Meta ads next to a keyword to search it. The keyword is marked as searched and its to-do ticks off.",
      "Copy the links of the stores you find. Paste them in box 2 (one per line) and click Check stores.",
      "In box 3, fill in visits and Trustpilot reviews if you have them, and click Add to tracker.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Searches / month (avg): the average over the last 12 months, from Google Keyword Planner.",
          "This month: searches in this calendar month. Green means more than 10% above the average: the season is on.",
          "Tracked sellers: how many of our competitors sell this exact product. Click it to see the stores and the ones that sell the same type.",
          "Need more: Yes when fewer stores sell it than we want: 5 for 50K+ searches, 3 for 5K+, 2 below that.",
        ],
      },
      {
        title: "The All keywords tab",
        steps: [
          "Click All keywords at the top right.",
          "Search, or filter by Category, Trend, Min searches, Words and Market.",
          "Pick in Open in what a click opens: Google Shopping, the Ads Library or Google Trends.",
          "Click a country code next to a keyword to open it for that country.",
          "Tick up to 5 keywords and use Compare to see them side by side.",
        ],
      },
    ],
    watch: [
      "Searches / month is a yearly average, not today. Check This month to see if the season is on now.",
      "500K is the top number Keyword Planner gives. The real number can be higher.",
      "\"brand search\" means a word in it is most likely a brand. We can't sell other brands, so skip it.",
      "\"not our niche?\" means none of our competitors sell anything like it. It's left out of Research first and the to-do.",
      "The list holds the 2,500 keywords with the most demand per market. The first load after an update can take about 25 seconds; after that it's instant.",
      "Add every Shopify fashion store for this market. Leave out big marketplaces, affiliate brands (like Miinto), eBay sellers and non-fashion stores.",
    ],
    connects: [
      { label: "Competitors", href: "/competitors", why: "stores you add show up there" },
      { label: "To-do", href: "/todos", why: "\"Search 5 keywords for competitors\" comes from Research first" },
      { label: "Seasons", href: "/season-board", why: "the keywords and their monthly searches come from there" },
      { label: "Product Ideas", href: "/opportunities", why: "the products competitors sell for a keyword" },
    ],
    shots: [
      {
        src: "/guides/keyword-maker-1.jpg",
        caption: "Find Competitors, top of the page.",
        marks: [{ n: 1, x: 87.7, y: 10.1 }, { n: 2, x: 16.3, y: 28.4 }, { n: 3, x: 30.2, y: 28.4 }, { n: 4, x: 2.6, y: 57.8 }, { n: 5, x: 79.8, y: 70 }],
      },
      {
        src: "/guides/keyword-maker-2.jpg",
        caption: "Find Competitors, scrolled down.",
        marks: [{ n: 6, x: 3.2, y: 79 }],
      },
    ],
    when: "A few keywords every day (from the to-do)",
    who: "Owner",
  },
  "/season-board": {
    what: "Step 3 of 5 in product research: when to list. Which clothing types to add this month, how many per store, and when to spend more or less. Product Ideas uses the same season rule to put in-season products first.",
    steps: [
      "Pick the Country at the top right: US (Susan & Allen), UK (Carter & Collins), IE (Walsh & Farley) or AU (Helen Downey).",
      "Check the orange Peak starting box if it shows: a clothing type is starting its season at our competitors. Click a line to see what to push.",
      "Look at the year strip. NOW marks this month. Click another month to plan ahead; the whole page then shows that month.",
      "Start with What to add this month. Each row is a clothing type whose searches are going up, with how many products each store should add (+15, +20, +10 or stop). Click a row to see why.",
      "Click Plan the next upload or Product Importer in that row to add the products.",
      "Check Keywords to list now. A red Missing badge means that store has no product for the search yet: add one before the season. Copy list plan copies the list as text.",
      "Want the full list? Click Show all keywords, or one of the tiles: List now, Push budget or Phase out.",
    ],
    parts: [
      {
        title: "The statuses",
        steps: [
          "List now: searches start to climb next month. List it now so Google knows the product before the season.",
          "Indexing: same month as List now, but every store already has a product for it.",
          "Push budget: searches are going up. The product should be live; spend more.",
          "At peak: the top month of searches.",
          "Phase out: the 2 months after the top. Spend less.",
          "Evergreen: even the quietest month has 60% or more of the top month. Off-season: nothing to do now.",
        ],
      },
    ],
    watch: [
      "List before the season starts. A new product needs a few weeks before Google shows it.",
      "Phase out does not mean delete. It means stop spending on it.",
      "The search numbers are estimates. The timing per clothing type is reliable; the exact numbers are not.",
      "Start with a small test batch of 15. The hit rate (winners ÷ products with €10+ spend in the last 30 days) decides if you add more.",
      "Keywords under 1,000 searches a month are hidden. Change this in Settings (saved in this browser only).",
      "A new Keyword Planner file asks: OK replaces all keywords of that country, Cancel only adds and updates.",
      "Have an idea for a new keyword? Click Suggest a new keyword at the bottom. The owner approves or rejects it.",
    ],
    connects: [
      { label: "Product Ideas", href: "/opportunities", why: "competitor products to fill the Missing gaps, and the upload planner" },
      { label: "Product Importer", href: "/product-importer", why: "bring the missing products into the store as drafts" },
      { label: "Find Competitors", href: "/keyword-maker", why: "uses the same keywords to find new competitor stores" },
      { label: "Competitors", href: "/competitors", why: "competitor visitors per clothing type (moved there from this page)" },
      { label: "Product Performance", href: "/product-performance", why: "ROAS vs breakeven per store (the old Store budget board)" },
      { label: "Calendar", href: "/calendar", why: "the same dates; the events of the chosen month show on this page" },
    ],
    shots: [
      {
        src: "/guides/season-board-1.jpg",
        caption: "Seasons, top of the page.",
        marks: [{ n: 1, x: 67.5, y: 9.7 }, { n: 3, x: 89.3, y: 62.5 }, { n: 7, x: 2.5, y: 30.6 }],
      },
      {
        src: "/guides/season-board-2.jpg",
        caption: "Seasons, scrolled down.",
        marks: [{ n: 4, x: 2.5, y: 10.2 }, { n: 6, x: 71.9, y: 61.2 }],
      },
    ],
    when: "Every month",
    who: "Owner",
  },
  "/opportunities": {
    what: "Step 4 of 5 in product research: exactly what to list. Products our competitors sell that we don't have yet, with the season of each clothing type from Seasons. Plan the next upload picks the best mix for a store; you review, import as a draft, fix the listing and do a final check. Nothing goes live from this page.",
    steps: [
      "Check the line under the title: when the last scan ran and how many products it read. It scans by itself every morning at 06:30. Click Scan competitors only if you need it now.",
      "Open Plan the next upload. Pick a Store and Plan for (next 1, 3, 7 or 14 days) and click Build batch. In-season clothing types get more products, off-season ones fewer (see the Season column). Then click Select these ... for the store. Only that batch shows below: untick any you don't want and click Approve all and open Product Importer (it approves them and opens the Product Importer with them in the box). From Seasons, the Pick ... button opens this with the store and type filled in.",
      "On To review, read each card: category, competitors, Evidence and Potential (out of 100), and the green season badge per market (for example US: List now). Click the title for the sources, what we saw and the risks.",
      "Choose the store top right on the card (Choose store…). Then click Approve, Later or Reject. Tick several cards to do this in one go in the bar.",
      "On Approved, tick the products (or use the batch) and click Send to Product Importer. It opens the Product Importer with them in the box: click Write listings there.",
      "On the Product Importer: check each listing (before and after, GMC check), set the price, Approve, put it in Shopify as a draft and publish it (max 10 a day per store).",
      "Back here, the card on Importing shows where it is in the Product Importer (Writing, Ready to check, Approved, Draft in Shopify). Once it is a Shopify draft or published, it moves to Ready by itself. An error moves it to Importing as failed: send it again.",
      "Older ideas imported the old way (quick import) still show Import now, Adapt listing and the checklist on their card. Finish those as before.",
    ],
    parts: [
      {
        title: "Filters and shortcuts",
        steps: [
          "Keyword box: shows only products with every word of the keyword in the title.",
          "Searched a lot, competitors sell it, we don't: click a keyword to see the product ideas for it in that market. Clear keyword shows all again.",
          "From fast growers: only products of stores with 30K+ visits last month, up from under 10K or doubled.",
          "In season now: only clothing types that are List now or Push budget this month in their market (same rule as Seasons).",
          "Store, Market, Competitor, Category, Season/event and Priority filter the cards.",
        ],
      },
    ],
    watch: [
      "Every import is a draft. Nothing goes live until someone publishes it in Shopify.",
      "\"Possible duplicate\" in orange means we may already sell it. Check the store before you approve.",
      "A price with * is a guess of the currency, based on the competitor's country.",
      "\"timing is a guess\" means the season date was not found in the calendar.",
      "No season badge means there is no Keyword Planner data for that type and market yet. Upload a file on Seasons.",
      "Ready for final review stays grey until every check is ticked.",
      "A rejected product only comes back if 2 or more extra competitors start selling it.",
      "What many competitors sell counts stores that list it. It is not a sales number.",
    ],
    connects: [
      { label: "Product Importer", href: "/product-importer", why: "the import queue and the AI listing tool for the Adapt step" },
      { label: "Competitors", href: "/competitors", why: "the stores we scan; fast growers come from there" },
      { label: "Seasons", href: "/season-board", why: "what to list before the season starts" },
      { label: "Find Competitors", href: "/keyword-maker", why: "the keywords competitors sell and we don't" },
      { label: "Listings", href: "/listings", why: "check the product once it is live" },
    ],
    shots: [
      {
        src: "/guides/opportunities-1.jpg",
        caption: "Product Ideas, top of the page.",
        marks: [{ n: 1, x: 0.9, y: 24.1 }, { n: 2, x: 2.0, y: 53.8 }, { n: 3, x: 2.1, y: 62.6 }, { n: 5, x: 9.5, y: 62.6 }, { n: 6, x: 21.8, y: 62.6 }, { n: 8, x: 27.6, y: 62.6 }],
      },
      {
        src: "/guides/opportunities-2.jpg",
        caption: "Product Ideas, scrolled down.",
        marks: [{ n: 4, x: 89.3, y: 6.9 }],
      },
    ],
    when: "A few times a week",
    who: "Owner",
  },
  "/research": {
    what: "Two tabs. Testing tracks the products we test with Meta ads and tells you when to kill or scale them. Research holds the checks a product must pass before we test it.",
    steps: [
      "Before a new test, click Research at the top right, then New research.",
      "Fill in the product name and niche, then the checks: 1. Google Trends, 2. Top-3 best-sellers (TrendTrack + Claude), 3. active ads of the competitor.",
      "Fill in 4. Reach and Ad age (days). Tick Collection ad if it is one. The line below shows Pass or Fail.",
      "Fill in the tiebreakers: 5a new ads per day, 5b momentum, 5c sold by more than one store. Pick a Verdict (Test, Skip or Maybe) and click Save research.",
      "To start a test, go to Testing and click + Add Test. Pick the store and the product, the launch date, budget per day and COGS per order, and click Add Product Test.",
      "Every day, click Edit on the test, type the new totals and the today and yesterday numbers, and click Save.",
      "Read Kill Progress and Scale. The status changes to killed or scaling by itself when you save.",
    ],
    parts: [
      {
        title: "Kill and scale rules (Testing tab)",
        steps: [
          "Kill: $10 spend with CPC over $1 and 0 ATC · $20 and 0 ATC · $30 and 0 sales · $60 and fewer than 2 sales.",
          "Kill Progress shows spend against the next kill step. Orange is close; red with KILL means a rule is hit.",
          "Scale: 4 dots, one per gate: spend over $60, total profit over 20%, today over 20%, yesterday over 20%. SCALE shows when all 4 are green.",
          "After $30 spend, Edit also shows the Scale gate status with the numbers.",
        ],
      },
      {
        title: "The reach check (Research tab)",
        steps: [
          "Ad age up to 7 days: 50,000 reach. 8 to 14 days: 100,000. 15 to 21 days: 200,000. Over 21 days: 300,000.",
          "A collection ad needs double.",
          "Active ads: 25 or more is a pass.",
        ],
      },
    ],
    watch: [
      "Testing is for the Meta stores. Its numbers are typed in by hand in dollars, so they are only as good as the last update.",
      "Only test products whose Research verdict is Test.",
      "The page doesn't check Google Trends or best-sellers for you. Look them up and write down what you found.",
      "Delete in Edit removes the test for good.",
      "The Product catalog under the tests shows units and revenue for the last 30 days, with COGS in USD from ShipGoods or the COGS Sheet.",
    ],
    connects: [
      { label: "Product Ideas", href: "/opportunities", why: "where product ideas come from" },
      { label: "Competitors", href: "/competitors", why: "check how many stores sell it" },
      { label: "Product Performance", href: "/product-performance", why: "how the product does once it sells" },
    ],
    shots: [
      {
        src: "/guides/research-1.jpg",
        caption: "Product ROAS Sheet, top of the page.",
        marks: [{ n: 1, x: 91.9, y: 9.8 }, { n: 5, x: 92.3, y: 32.3 }, { n: 7, x: 74.5, y: 23.9 }],
      },
    ],
    when: "Before every new product test",
    who: "Owner",
  },
  "/product-importer": {
    what: "Step 5, the last step after Product Ideas: bring new products into a Google store with a listing that follows the Google (GMC) rules. The ideas you sent from Product Ideas wait here; the AI writes the listing, you check it, it goes into Shopify as a draft and you publish (max 10 a day).",
    steps: [
      "Check Google feed changes today at the top. Each store may change at most 10% of its feed per day. When a store is Full, wait until tomorrow.",
      "Open New listings. Ideas you sent from Product Ideas show in the green box: click \"N for <store>\" to put them in the box (one store at a time). Or paste Shopify product links yourself (one per line) and pick the Store. Add notes if you know facts (for example the real fabric) and click Write listings. Keep the page open while it writes.",
      "Open the Check tab. Click a product to compare before and after: title (70 to 100 characters), description, key features, photos and the GMC check.",
      "Fix the red GMC items and set Your price. Click Save edits, or type what to change and click Rewrite.",
      "Click Approve. Approve all approves every product that passes the GMC check and has a price.",
      "On Approved, click Put in Shopify as draft (or Put all in Shopify as draft). The draft also gets the competitor's size chart (in our sizes, cm) and goes into the right collections (gender, category, New In). The line under the product says what was added.",
      "On In Shopify (draft), click Publish (put live). Max 10 per store per day; the count is under Published today.",
    ],
    parts: [
      {
        title: "The other tabs",
        steps: [
          "Quick import: load a single product, many links or a whole store or collection. Set the price rule and click Import ... as draft. The Import queue holds the products approved on Product Ideas.",
          "AI listing tool: paste product details, a competitor link or an image description, pick the target store and click Write listing. Copy the title, description, key features and file names into the draft.",
          "GMC check: paste a product link (or Type it in) to see what Google would flag before you list it.",
          "The tiles (Ready to check, Approved, Draft in Shopify, Published today) open the New listings list.",
        ],
      },
    ],
    watch: [
      "The list follows Shopify by itself: every load, every minute while the page is open and every hour in the background. A product published, archived or deleted in Shopify moves to Live or Rejected with the reason. Sync with Shopify checks right now.",
      "Nothing goes to Shopify until you approve it, and it goes in as a draft first. Quick import also only makes drafts.",
      "Every listing is written with the Google Merchant Center SEO listing prompt, word for word (title, 5 sentences, 3 key features, 20 file names).",
      "No size chart when the competitor page has none you can read; sale, gift, price and home page collections are never picked. Add those by hand if needed.",
      "Publish 10 a day per store at most, and keep within the 10% feed limit.",
      "The GMC check here covers text, title, price and images. GTIN/brand, shipping and the landing page are checked by Merchant Center after the feed updates.",
      "No competitor brand names or logos in the title, text or photos.",
      "Delete only removes a product from this list. Nothing changes in Shopify.",
      "A product with Error: click Retry.",
    ],
    connects: [
      { label: "Product Ideas", href: "/opportunities", why: "approved ideas land in the Import queue here" },
      { label: "Seasons", href: "/season-board", why: "which products to add before the season" },
      { label: "Listings", href: "/listings", why: "check the product once it is live" },
      { label: "GMC Health", href: "/gmc-health", why: "the 10% feed limit and products Google rejected" },
    ],
    shots: [
      {
        src: "/guides/product-importer-1.jpg",
        caption: "Product Importer, top of the page.",
        marks: [{ n: 1, x: 2.0, y: 45.4 }, { n: 2, x: 10.8, y: 58.3 }, { n: 3, x: 2.8, y: 96.4 }, { n: 6, x: 7.8, y: 96.4 }, { n: 7, x: 14.0, y: 96.4 }],
      },
    ],
    when: "When adding products",
    who: "Owner / team",
  },
  "/listings": {
    what: "All live products in the Google stores, checked for feed and listing problems, with how to fix each one. Open it to clean up titles and listings that hurt us on Google Shopping.",
    steps: [
      "Pick a Store, or leave it on all stores.",
      "Click a tile: Must fix, Tips only or Sold out. Live products shows all. The page starts on Must fix when there are any.",
      "Look at Most common problems. Click one to see the products with that problem and how to fix it.",
      "For repeated words, colour in the title or size in the title, click Check & fix ... products (or Fix on one product).",
      "In the window, untick any change you don't want. Click Confirm and save ... changes to Shopify.",
      "For other problems, open the product in the list, read How to fix, and click Edit in Shopify or the fix button.",
      "Use the search box to find one product by name.",
    ],
    watch: [
      "Nothing changes in Shopify until you click Confirm in the window.",
      "Each fix counts for the 10% feed limit of the day (the bar at the top). Don't fix more than the store has left.",
      "Auto-fix only works for repeated words, colour in the title and size in the title. The rest you fix by hand in Shopify.",
      "Live means published on the online store. Drafts are not on this page.",
      "The list comes from each store's public product feed, updated every 15 minutes. A fix you just made can take that long to show.",
      "If a store failed to load, its products may be missing. Reload in a few minutes.",
    ],
    connects: [
      { label: "GMC Health", href: "/gmc-health", why: "what Google itself rejected, and the 10% feed limit" },
      { label: "Product Importer", href: "/product-importer", why: "new products get the same GMC check before they go live" },
      { label: "Product Alerts", href: "/product-alerts", why: "products to draft or fix for their numbers" },
    ],
    shots: [
      {
        src: "/guides/listings-1.jpg",
        caption: "Listings, top of the page.",
        marks: [{ n: 1, x: 1.6, y: 55.2 }, { n: 2, x: 26.7, y: 26.1 }, { n: 3, x: 2.4, y: 62.1 }, { n: 4, x: 51.1, y: 74.7 }, { n: 7, x: 85.2, y: 55.2 }],
      },
      {
        src: "/guides/listings-2.jpg",
        caption: "Listings, scrolled down.",
        marks: [{ n: 6, x: 5.2, y: 35.6 }],
      },
    ],
    when: "Weekly",
    who: "Owner / team",
  },
  "/product-performance": {
    what: "Each product's units, revenue, ad spend and ROAS next to its breakeven ROAS (no profit, no loss), with COGS, refunds, profit and margin. Open it to see which products earn the ad money and which burn it.",
    steps: [
      "Pick the date range at the top right (Last 30 days by default).",
      "Read ROAS vs breakeven per store: each store's ROAS, breakeven ROAS and Above or Below breakeven.",
      "Pick a Store to see only its products.",
      "Click a column header to sort (Units, Revenue, Ad spend, ROAS, BE ROAS, COGS/unit, Profit, Margin). Click again to flip.",
      "Look for red ROAS: the product is below its breakeven ROAS.",
      "Click a tile to change the list: Products (all, also without sales), With sales or With COGS. Units sold sorts the most sold first.",
      "Decide what to do on Product Rules, Product Alerts or the Drafting System.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "ROAS: green at or above the product's BE ROAS, red below it.",
          "BE ROAS: 1 ÷ (1 − COGS% − transaction fee%).",
          "COGS/unit: what we pay the supplier, shown in EUR.",
          "Refunds: money refunded on this product in the period. It is taken off the profit.",
          "Margin: green from 30%, orange 0 to 30%, red below 0.",
          "Source: where the COGS comes from: SG (real ShipGoods cost), SG catalog, Sheet, Quote, Estimate or None.",
        ],
      },
    ],
    watch: [
      "A high ROAS on very little spend proves nothing yet. Look at spend and units together.",
      "ROAS per product uses Google Shopping spend only. Meta and TikTok stores show \"—\"; see the store table for them.",
      "Everything on this page is in EUR. USD and GBP are converted at the daily ECB rate.",
      "Refunds are not in the ROAS. A product can look good here and still lose money on refunds.",
      "Profit and margin are only shown when the COGS is known. \"Estimate\" means the COGS is a guess.",
    ],
    connects: [
      { label: "Product Rules", href: "/product-rules", why: "the same numbers turned into Draft, Review, Live or Scale" },
      { label: "Product Alerts", href: "/product-alerts", why: "the products to act on now" },
      { label: "Drafting System", href: "/drafting-system", why: "decide which products to take offline" },
      { label: "Price Suggestions", href: "/price-suggestions", why: "raise the price to lower the breakeven ROAS" },
    ],
    shots: [
      {
        src: "/guides/product-performance-1.jpg",
        caption: "Product Performance, top of the page.",
        marks: [{ n: 1, x: 89.6, y: 9.9 }, { n: 2, x: 2.4, y: 47.1 }, { n: 3, x: 1.6, y: 82.5 }, { n: 4, x: 29.6, y: 87.8 }, { n: 5, x: 52.5, y: 87.8 }, { n: 6, x: 21.9, y: 28.4 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/product-alerts": {
    what: "Products with a problem that needs action: rejected by Google (GMC), or a drafting rule that says act now. Each alert shows the problem, why (the numbers) and how to fix it.",
    steps: [
      "Click Critical (act now) to start with the most urgent. Open alerts shows all of them.",
      "Pick a Store or Severity (Critical, Warning, Info) to narrow the list.",
      "Work from the top. The #rank is the euros per month at stake; move the mouse over it to see why.",
      "Read Why (the numbers) and How to fix. Click the product name to open it in Shopify, or the red fix button if there is one.",
      "Check the badge: Fits today's 10% means you can draft it today. Wait: today's 10% is used means do it tomorrow.",
      "Do the fix in Shopify (or Adgain), then click Mark done.",
      "Click Done to see what is finished. Undo puts a marked alert back.",
    ],
    parts: [
      {
        title: "The rules",
        steps: [
          "Disapproved in Google Merchant Center (critical): fix it as the alert says.",
          "Rule 1, Spending with no sales (critical): €30+ Google spend in 30 days and 0 sales. Draft it.",
          "Rule 4, Sells but loses money on ads (critical): €50+ spend and ROAS under 1. Draft it.",
          "Coach rule, 30-day ROAS under 1.9: it sells, €30+ spend, ROAS under 1.9. Draft it. Raising the price first is optional.",
          "Rules 6, 7, 9 and 10 (30-day ROAS 1.9 to 2.2): improving, high spend at low ROAS, falling, or no sales in 14 days. Check it; keep it live.",
          "Below breakeven ROAS: raise the price, or exclude or draft it. Store is below breakeven: one alert for the whole store.",
        ],
      },
    ],
    watch: [
      "30-day ROAS 1.9 or higher is never drafted (Kevin's rule).",
      "An alert closes by itself once Shopify shows the product as draft or archived. This is checked every hour and when the page opens.",
      "A done alert stays done, even when the numbers change.",
      "Drafting uses the 10% feed limit of the day, also changes made directly in Shopify.",
      "Product rules only work for Google stores. Meta and TikTok stores get one alert per store.",
      "Not checked yet: the single-variant rule, rules 2 and 3 (live date), a sudden rise in refunds and competitor price changes.",
    ],
    connects: [
      { label: "Product Rules", href: "/product-rules", why: "every product with its status; Mark done here shows as Done there" },
      { label: "Product Performance", href: "/product-performance", why: "the numbers behind the alerts" },
      { label: "GMC Health", href: "/gmc-health", why: "rejected products and the 10% feed limit" },
      { label: "Price Suggestions", href: "/price-suggestions", why: "when the fix is a price raise" },
    ],
    shots: [
      {
        src: "/guides/product-alerts-1.jpg",
        caption: "Product Alerts, top of the page.",
        marks: [{ n: 1, x: 28.8, y: 28.4 }, { n: 2, x: 1.6, y: 44.4 }, { n: 3, x: 2.2, y: 62.9 }, { n: 4, x: 2.1, y: 68.6 }, { n: 5, x: 29.7, y: 95.9 }, { n: 6, x: 90.4, y: 62.8 }, { n: 7, x: 51.0, y: 28.4 }],
      },
    ],
    when: "Every day",
    who: "Owner",
  },
  "/product-rules": {
    what: "Every product with its status: Draft, Raise price, Review, Live, Scale, New or Done. It uses the same rules and the same answers as Product Alerts, so open it to see the whole store at once.",
    steps: [
      "Click a tile or a status pill: To draft, Raise price first or To review. Click it again to see all.",
      "Pick a Store if you only want one.",
      "Leave the table on do first: the changes worth the most euros are on top. Click a column header to sort another way.",
      "Click a row to read the rule that gave the status.",
      "Act on it: draft the product in Shopify (click the product name), or raise the price on Price Suggestions.",
      "Mark the alert done on Product Alerts. A product drafted in Shopify turns Done by itself.",
    ],
    parts: [
      {
        title: "The statuses",
        steps: [
          "Draft: €30+ spend and no sales (rule 1), ROAS under 1 (rule 4), or €30+ spend and 30-day ROAS under 1.9 (Kevin).",
          "Raise price: on review and it sells, and Price Suggestions has a raise. Raise it 10% once, check again after 7 days.",
          "Review: ROAS going up or down, high spend at low ROAS, no sales in 14 days, below breakeven, or 30-day ROAS up to 2.2.",
          "Scale: ROAS above 2.2 with 3+ sales and spend above the threshold. Add budget.",
          "Live: fine, nothing to do. New: no spend and no sales yet. Done: drafted in Shopify or marked done on Product Alerts.",
        ],
      },
      {
        title: "The colours",
        steps: [
          "ROAS: red below breakeven, green from 2.2, orange in between.",
          "Margin: green above 20% net profit, orange 0 to 20%, red losing money. \"pre-ads\" means a Meta store (margin before ads).",
          "\"no COGS\" or \"est.\": the cost price is missing or a guess, so the margin can be wrong.",
        ],
      },
    ],
    watch: [
      "30-day ROAS 1.9 or higher is never drafted.",
      "Draft is done in the real store. Only draft when you are allowed to decide.",
      "Keep within the 10% feed limit of the day (the bar at the top).",
      "Revenue and spend are in the store's own currency.",
      "Meta stores (LUMEGLASSES) have no spend per product. Their status is based on the whole store and on margin.",
    ],
    connects: [
      { label: "Product Alerts", href: "/product-alerts", why: "the same rules as a to-do list; mark them done there" },
      { label: "Product Performance", href: "/product-performance", why: "the numbers behind each status" },
      { label: "Price Suggestions", href: "/price-suggestions", why: "the price raise for Raise price products" },
      { label: "Drafting System", href: "/drafting-system", why: "the full drafting rules" },
    ],
    shots: [
      {
        src: "/guides/product-rules-1.jpg",
        caption: "Product Rules, top of the page.",
        marks: [{ n: 1, x: 43.3, y: 28.4 }, { n: 2, x: 1.6, y: 62.4 }, { n: 3, x: 4.7, y: 67.6 }, { n: 4, x: 2.0, y: 73.3 }, { n: 5, x: 17.4, y: 80.5 }, { n: 6, x: 41.8, y: 57.4 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/drafting-system": {
    what: "Which products in the Google stores to take offline (set to draft), using the Ascend Drafting System rules. Open it to find the products that waste ad money, so you can draft them in Shopify.",
    steps: [
      "Check the Google feed changes today bar at the top. Each store can change at most 10% of its feed per day, and drafts count. \"Full\" means drafts wait until tomorrow.",
      "Click the Need action tile to jump to Products needing action. The line on top shows the period, how many to draft, how many price raises and how many products were checked.",
      "Products are grouped per store. Next to the store name you see Feed changes left today and drafts left.",
      "Work from the top. Do first ranks the products by euros per month at stake. Hover the rank to see why. Under it you see which rule matched.",
      "Read the Action: Draft (red) or Price +10% (orange). \"today\" means it fits in today's feed room. \"tomorrow (10% used)\" means wait a day.",
      "Click a row to see the details: spend, sales, ROAS and clicks over 7, 14 and 30 days, and CPC.",
      "Set the product to draft in Shopify yourself. This page changes nothing. Write down product, date and rule number.",
      "For Price +10%, raise the price once on Price Suggestions and check again after 7 days.",
      "Once a week, tick off the Weekly routine at the bottom. Rules 1, 2 and 3 are not checked by the page: check those yourself in Adgain (Open Adgain button).",
    ],
    parts: [
      {
        title: "The rules on the page",
        steps: [
          "Check the rules from top to bottom. The first rule that matches decides. Stop there.",
          "Hard rules (1–5): always draft, any day, no exceptions.",
          "Review rules (6–11): only for products on the review list, which means 30-day spend at or above the threshold and 30-day ROAS of 2.2 or lower.",
          "Rule 8 (coach Kevin): 30-day ROAS below 1.9 → draft. 1.9 or higher is never drafted.",
          "Rule 9: ROAS going down 30d → 14d → 7d and 30-day ROAS 1.9–2.2 → raise the price 10%, only once.",
          "Single variants: a size or colour with €30+ spend and ROAS below 0.7 since live is taken out on its own with an Adgain automation.",
          "Exceptions: a trending niche may stay 7 more days (once, write down why). Seasonal products out of season are drafted. If the whole store's CPC is above €1 for 7 days, don't use rule 5.",
        ],
      },
    ],
    watch: [
      "The page only checks rules 4, 5 and 6–11. Rules 1–3 need the date a product went live, which the page doesn't have. Check those in Adgain.",
      "The numbers on this page come from Google Ads and Shopify (spend in EUR, revenue converted to EUR), all over the last 30 days. Adgain can show slightly different numbers.",
      "Rules 7 and 10 say Draft in the rules table, but with Kevin's 1.9 rule a product they hit is kept. They never show up in the list.",
      "Products already drafted in Shopify are left out and listed under \"Already drafted in Shopify\".",
      "Max 50 drafts per store per day, and the 10% feed limit counts every change, also ones made in Shopify directly. Start with the worst products.",
      "New products: always import as draft and publish 10 a day. Never import live.",
    ],
    connects: [
      { label: "Price Suggestions", href: "/price-suggestions", why: "do the Price +10% (rule 9) there" },
      { label: "GMC Health", href: "/gmc-health", why: "the daily 10% feed limit and the change log" },
      { label: "Product Rules", href: "/product-rules", why: "the same drafting check per product" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "excluding products inside a campaign instead of drafting them" },
    ],
    shots: [
      {
        src: "/guides/drafting-system-1.jpg",
        caption: "Drafting System, top of the page.",
        marks: [{ n: 1, x: 2.0, y: 45.4 }, { n: 2, x: 75.3, y: 28.4 }, { n: 9, x: 11.2, y: 80.5 }],
      },
      {
        src: "/guides/drafting-system-2.jpg",
        caption: "Drafting System, scrolled down.",
        marks: [{ n: 3, x: 1.7, y: 14.4 }, { n: 4, x: 2.2, y: 22.4 }, { n: 5, x: 79.3, y: 29 }, { n: 6, x: 95.5, y: 23.3 }, { n: 8, x: 78.0, y: 22.4 }],
      },
    ],
    when: "Once a week",
    who: "Owner",
  },
  "/gmc-health": {
    what: "Google Merchant Center health for the Google stores: products Google disapproved, products flagged as counterfeit, Google's lower-price suggestions and the daily feed change limit. Open it to fix or draft products that can't be shown on Google Shopping.",
    steps: [
      "Check the feed limit cards at the top. Each store shows the feed changes used today (max 10% of its products) and drafts used. \"Limit reached\" means new changes wait until tomorrow.",
      "Pick a store in the store menu on the right, or keep All Google stores.",
      "Start on the Disapproved tab. Products are grouped by Google's reason, with the number of items and the spend. Read How to fix under each group.",
      "Look at the rule line on top: \"to draft\" (0 sales in 30 days) and \"to fix\" (has sales). Click Draft all … with 0 sales to draft them all at once. You confirm first.",
      "For a product with sales, read How to fix this one. For a photo problem click Fix automatically, Generate photo or Upload clean photo. You always see a preview before Apply: swap photo in Shopify.",
      "For other problems click the button in the row (Open in Shopify, Check price, Open page, Merchant Center…). GMC opens Merchant Center and copies the item ID, so you can paste it in the search.",
      "Open the Draft now tab. Tick the live products flagged as counterfeit, or click Select all live, then click Draft selected.",
      "Open Price suggestions. Only tick rows marked OK to apply, then click Apply selected.",
      "Open Change log to see every change from the last 14 days. Click Cancel on a queued change you don't want any more.",
    ],
    parts: [
      {
        title: "The tabs",
        steps: [
          "Disapproved: only problems that block Shopping ads or free listings. Updated every hour. \"New this week\" means first seen since Monday. Spend and sales are for the last 30 days.",
          "Draft now: live products disapproved for counterfeit (fake brand). Drafting saves product, date and the reason.",
          "Price suggestions: Google's lower price, with COG% (supplier cost as % of price) now and after. Blocked means the cost would be too high a share of the price. No COGS means it can't be checked.",
          "Change log: every price, title, draft and publish change made from the dashboard. Queued means it was over the daily limit and runs the next morning.",
        ],
      },
    ],
    watch: [
      "Coach Kevin's rule: disapproved with 0 sales → draft it, never delete it. With sales → fix it, usually the photo.",
      "Never remove another brand's watermark from a photo. Fix automatically only crops off supplier codes, promo text, badges and borders. If it can't, use a photo you own.",
      "A generated photo must look exactly like the real product. Check the preview carefully.",
      "If sales did not load, nothing is marked as 0 sales. Don't draft until they load.",
      "Every draft and price change counts toward the 10% feed limit, also changes made in Shopify directly (for example Kopy). Extra ones wait until tomorrow.",
      "After a fix, Google checks again within a few days. The product stays on the list until it is approved.",
      "Only the owner sees the action buttons and Sync now.",
    ],
    connects: [
      { label: "Drafting System", href: "/drafting-system", why: "the other reason to draft a Google product" },
      { label: "Price Suggestions", href: "/price-suggestions", why: "applied Google price changes are saved there" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "shows the disapproved count per store" },
      { label: "Listings", href: "/listings", why: "fix titles and listings of products" },
    ],
    shots: [
      {
        src: "/guides/gmc-health-1.jpg",
        caption: "GMC Health, top of the page. Account IDs and the access e-mail are blurred.",
        marks: [{ n: 1, x: 1.7, y: 39.2 }, { n: 2, x: 89.8, y: 51.3 }, { n: 3, x: 1.7, y: 51.3 }, { n: 4, x: 0.9, y: 58.3 }, { n: 5, x: 78.0, y: 79 }, { n: 6, x: 85.0, y: 92.1 }, { n: 7, x: 18.0, y: 51.3 }, { n: 8, x: 24.6, y: 51.3 }, { n: 9, x: 35.9, y: 51.3 }],
      },
    ],
    when: "Every day",
    who: "Owner",
  },
  "/google-scaling": {
    what: "What to do today in each Google store's ad account, following the OAK Media × Ascend scaling SOP: tracking, test campaign, PMax, budget, exclusions, winners and brand search. The page only advises. You make every change in Google Ads yourself.",
    steps: [
      "Pick the store with the buttons at the top right. The number after a store name is how many things to do there today.",
      "Read the tiles: Stage, Main budget (with the next step), On-target days, Spend / day and CPC (3 days). A red CPC is above the $1.50 limit.",
      "Read Do this today. DO means make this change. CHECK means something is wrong (for example tracking or CPC). WAIT means leave it alone. OK means nothing to do.",
      "Check Where you are in the SOP. The blue box is your current step. A red box at step 1 means tracking is not confirmed. Click Video ▶ to watch how a step is done.",
      "Look at Last 14 days. Each day shows budget, spend, clicks, CPC, conversions, revenue, ROAS and On target (ROAS 2.5 or more).",
      "Exclude: click Copy … Item IDs and paste them in the asset group in Google Ads. Click How to exclude for the steps.",
      "Check Optimise first and Re-check exclusions. Remove the exclusion of a product in Re-check if it is excluded.",
      "Winners: when the badge says Ready for a winner campaign, copy the Item IDs into the winner campaign.",
      "Brand search: when it says Ready, click Copy brand search prompt and paste it into Claude.",
    ],
    parts: [
      {
        title: "The SOP numbers on the page",
        steps: [
          "Test campaign: 2 full days. PMax on day 3. Days 1–4 after launch: change nothing.",
          "Scale: 2–3 days in a row at ROAS 2.5 or more → budget +20%. ROAS drops 50% after a raise → budget −15%.",
          "Exclude: $25 spent and ROAS below 1.8, or CPC above $1.50 after $5 spend (unless ROAS is 2.5+), or 0 Shopify sales. Last 30 full days.",
          "Optimise first: ROAS 1.8–2.2 after €25+ spend. Improve title, images or price before you exclude.",
          "Winners: ROAS 2.2 or more, last 14 days, 3+ conversions. Winner campaign from about €250 a day.",
          "Brand search: for Google-only stores, from about $400 a day.",
        ],
      },
    ],
    watch: [
      "This page changes nothing in Google Ads. Every change is yours to make.",
      "The ad accounts run in EUR. The SOP's dollar amounts are converted at today's ECB rate.",
      "ROAS here is Shopify revenue ÷ Google spend, the same as the Daily Report. Today never counts as a full day.",
      "Google conversions come in late. ROAS of the last 1–2 days can still go up. That's why you check exclusions every day but exclude every 2 days.",
      "Scale on consistency, not on one good day. Only full days since the last budget change count.",
      "CPC too high: don't scale. Talk to the coach about a domain switch.",
    ],
    connects: [
      { label: "Daily Report", href: "/daily-report", why: "the same spend, revenue and ROAS per day" },
      { label: "Product Performance", href: "/product-performance", why: "ROAS per product in more detail" },
      { label: "Drafting System", href: "/drafting-system", why: "take bad products out of the store, not only the campaign" },
      { label: "GMC Health", href: "/gmc-health", why: "fix disapproved products before you launch PMax" },
    ],
    shots: [
      {
        src: "/guides/google-scaling-1.jpg",
        caption: "Google Ads Scaling, top of the page.",
        marks: [{ n: 1, x: 60.1, y: 10.1 }, { n: 2, x: 2.4, y: 30.7 }, { n: 3, x: 2.4, y: 52.8 }, { n: 4, x: 2.4, y: 96.5 }],
      },
      {
        src: "/guides/google-scaling-2.jpg",
        caption: "Google Ads Scaling, scrolled down.",
        marks: [{ n: 6, x: 88.5, y: 39.3 }],
      },
    ],
    when: "Every day",
    who: "Owner",
  },
  "/price-suggestions": {
    what: "Price changes the dashboard suggests per product, based on ROAS, break-even ROAS, COGS% and margin. Open it to see which prices to raise or lower, and why.",
    steps: [
      "Click a tile to see only those: Price increases, Price decreases or High priority. Click it again to see all.",
      "Filter by Store or Rule if you want.",
      "Read Rules we use to see why a product can show up.",
      "Work from the top. Do first ranks the changes by euros per month at stake. \"waiting\" means the price changed less than 7 days ago.",
      "Click a row to see the reason, sales, spend, BE ROAS, margin and COGS. Big raises show a Price Ladder with dated steps to the target.",
      "Check COGS% now and after. Green is 28–32%, orange is close, red is outside.",
      "Click Apply, or Start ladder for a multi-step raise. You confirm twice. For a Google store the second check shows today's feed counter.",
      "Change the price in Shopify yourself. Apply saves the change here, but does not change the Shopify price.",
    ],
    parts: [
      {
        title: "The rules",
        steps: [
          "Review: raise price first (Google, with sales, 30-day ROAS 1.9–2.2) → +10% once.",
          "Thin margin: margin under 25% → raise toward 35%, max +10% per step.",
          "Google stores: 30-day ROAS under 1.9 → no price raise. Draft it on the Drafting System instead (Kevin's rule). Every raise rule starts at ROAS 1.9.",
          "Below break-even: ROAS more than 15% under BE ROAS → raise the price, max +10%.",
          "COGS% too high: cost over 40% of the price → raise toward 30%, max +10% per step.",
          "Possibly overpriced (Google): ROAS over 5 but 2 sales or less → −8%.",
        ],
      },
    ],
    watch: [
      "Apply does not change Shopify. It saves the change, starts the 7-day wait and counts in the Google feed limit. Change the price in Shopify the same day.",
      "After a change, a product waits 7 days before the next one. Max +10% per step.",
      "Prices are in the store's own currency (S&A and Lumé USD, C&C GBP). Ad spend is always EUR.",
      "Google products with 30-day ROAS under 1.9 are drafted on the Drafting System, not saved with a price raise.",
      "No COGS means the COGS% columns are empty. Check the cost on Supplier Costs before you raise.",
      "Each Google store can change at most 10% of its feed per day. If it's full, do it tomorrow.",
    ],
    connects: [
      { label: "Price Ladder", href: "/price-ladder", why: "Start ladder creates a ladder there" },
      { label: "Drafting System", href: "/drafting-system", why: "rule 9 sends price raises here" },
      { label: "Supplier Costs", href: "/supplier-costs", why: "where the COGS come from" },
      { label: "GMC Health", href: "/gmc-health", why: "the feed change counter and Google's own price suggestions" },
    ],
    shots: [
      {
        src: "/guides/price-suggestions-1.jpg",
        caption: "Price Suggestions, top of the page.",
        marks: [{ n: 1, x: 28.8, y: 28.4 }, { n: 2, x: 1.6, y: 57.1 }, { n: 3, x: 2.4, y: 64.4 }, { n: 4, x: 2.2, y: 90.7 }, { n: 5, x: 17.4, y: 91.5 }, { n: 6, x: 71.0, y: 85 }, { n: 7, x: 87.2, y: 91.5 }],
      },
    ],
    when: "Twice a week",
    who: "Owner",
  },
  "/price-ladder": {
    what: "Raise a product's price in small steps instead of one big jump, and check orders per day after each step. Open it when a ladder is ready for its next step.",
    steps: [
      "Click a tile to see only those: Active ladders, Ready for next step or Completed. Click it again to see all.",
      "To start a ladder, click New ladder. Pick the Store and the Product, check the Current price and type the Target price. Click Create ladder and confirm twice.",
      "Read the row: Step (for example 2/5), Price now, Next price, Target, COGS% now and next, and Orders/day on this step and on the step before.",
      "Look at Orders change. Green means orders went up, orange means a small drop, red means a drop of 15% or more.",
      "Ready means 7 days have passed on this price and orders per day dropped less than 15% (or went up): click Next step and confirm twice. Wait means fewer than 7 days, or a bigger drop. Hover the badge for the reason.",
      "Change the price in Shopify yourself, to the new price.",
      "Click a row to see all steps and the progress bar. Use Pause, Resume or Cancel there.",
    ],
    watch: [
      "This page never changes Shopify prices. Next step only saves it here. You change the price in Shopify yourself.",
      "Go to the next step only if orders per day dropped less than 15%.",
      "Orders/day is counted only over the days on this step, compared with the step before. The check runs each morning (07:45 Amsterdam) after 7 full days.",
      "A ladder never moves by itself. Each morning a job only checks the orders and sets Ready or Wait. You click Next step and change Shopify yourself.",
      "Steps end in .95 and are about 3 apart in the store's own currency (USD, GBP or EUR).",
      "Each price step of a Google store counts toward the 10% feed limit of that day.",
    ],
    connects: [
      { label: "Price Suggestions", href: "/price-suggestions", why: "Start ladder there creates a ladder here" },
      { label: "To-do", href: "/todos", why: "tells you when a step is ready" },
      { label: "Product Performance", href: "/product-performance", why: "check sales and ROAS after a step" },
      { label: "GMC Health", href: "/gmc-health", why: "the daily feed change counter" },
    ],
    shots: [
      {
        src: "/guides/price-ladder-1.jpg",
        caption: "Price Ladder, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 28.4 }, { n: 2, x: 85.8, y: 9.7 }, { n: 3, x: 33.8, y: 82.4 }, { n: 4, x: 82.6, y: 82.4 }, { n: 5, x: 2.1, y: 87.9 }, { n: 6, x: 2.4, y: 74 }, { n: 7, x: 7.2, y: 87.9 }],
      },
    ],
    when: "When the to-do list says a step is ready",
    who: "Owner",
  },

  // ---- Finance ----
  "/profit-loss": {
    what: "What is left of the money after every cost: cost of goods, ad spend, fees and refunds. Same columns and fees as the Ascend profit sheet, all in EUR. Open it to see if a store really makes money, not just sells.",
    steps: [
      "Pick the stores with Stores. It starts on the Google stores (the profit sheet). Clear it to see every store with data.",
      "Pick the period: Yesterday (the default), Today, Last 7 days, Last 30 days, Month (then pick the month) or Pick dates.",
      "Read the big Profit number at the top. Green is profit, red is a loss. Under it: the change and the margin on revenue.",
      "Read Where each euro of revenue went: the bar shows how much went to COGS, Ad spend, Fees, Refunds and what stayed as Profit.",
      "Check the row of tiles: Orders, Revenue, COGS, Ad spend, Refunds, Fees and ROAS. Each % compares with the period just before (shown top right, for example \"% = vs 1 – 8 Nov\").",
      "Read the store table from left to right until Profit and Margin. Month to date shows under the Total when your period starts after the 1st.",
      "Open By store: all sheet columns for every column of the profit sheet, and Day by day to find the day that went wrong.",
      "Scroll to Year overview (Sep 2026 – Aug 2027) to compare months. Profit by store shows which store did best each month.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Gross revenue: what customers paid, from Shopify. Net revenue: gross minus refunds.",
          "Refunds: on the day the refund was made. \"(€… pending)\" means Shopify still shows \"Refund pending\" (for example a Whop refund). It is counted already.",
          "Cost of goods: from the supplier costs. A star (*) means part of it is an estimate (average COGS per order on a day without supplier costs).",
          "Media buyer fee: a % of ad spend, only from the start date set in Store Settings. Transaction fee: 6% of gross revenue for Google stores, 2.9% for LUMEGLASSES.",
          "Profit before refunds, then Profit: profit before refunds minus refunds.",
          "ROAS = net revenue ÷ ad spend. Gross ROAS = gross revenue ÷ ad spend. Profit % and COGS % are shares of gross revenue.",
        ],
      },
    ],
    watch: [
      "Revenue is not profit. A store can sell well and still lose money because its ads or refunds cost too much.",
      "A star (*) on COGS means an estimate. The real cost is not in yet, so the profit can still change.",
      "Today is not a full day yet. Yesterday is the first full day to judge.",
      "The sheet and this page can differ a little: we use the ECB rate of each day, and the full Google Ads day from Windsor.",
      "September 2026 only exists in the sheet. The note at the bottom of the page says when the dashboard data starts.",
      "Everything is in EUR. USD and GBP are converted at the daily ECB rate. The data refreshes every hour, and every 10 minutes while the dashboard is open.",
    ],
    connects: [
      { label: "COGS Invoices", href: "/cogs-invoices", why: "the supplier charges behind Cost of goods" },
      { label: "Refund Report", href: "/refund-report", why: "why the Refunds column is high" },
      { label: "Daily Report", href: "/daily-report", why: "the same day numbers per store, for the morning check" },
      { label: "Store Settings", href: "/store-settings", why: "set the media buyer fee and its start date" },
      { label: "Cashflow & Balance", href: "/cashflow", why: "profit is not cash: see where the money really is" },
    ],
    shots: [
      {
        src: "/guides/profit-loss-1.jpg",
        caption: "Profit & Loss, top of the page.",
        marks: [{ n: 1, x: 1.6, y: 39.4 }, { n: 2, x: 12.3, y: 39.4 }, { n: 3, x: 4.7, y: 56.3 }, { n: 4, x: 31.7, y: 56.3 }, { n: 5, x: 4.2, y: 78.6 }, { n: 6, x: 3.9, y: 92.6 }],
      },
      {
        src: "/guides/profit-loss-2.jpg",
        caption: "Profit & Loss, scrolled down.",
        marks: [{ n: 7, x: 2.4, y: 10.6 }, { n: 8, x: 2.4, y: 45.9 }],
      },
    ],
    when: "Weekly and at month end",
    who: "Owner",
  },
  "/cashflow": {
    what: "How much cash we have right now, where it sits (bank, Shopify Payments, Whop, PayPal), and what came in and went out per day. All in EUR. Open it before a big spend, so you know what you can really use.",
    steps: [
      "Read the four tiles: Total cash (bank + processors), Money in (7 days), Money out (7 days) and In minus out (7 days). Click a tile to jump to the part it comes from.",
      "Read the sub line of Total cash. \"missing: …\" lists balances that are not in the total yet.",
      "In Where your money is, check each place: Bank, Shopify Payments, Whop, PayPal and Total.",
      "Read the line below it: Liquid now (in the bank), Can withdraw now, On the way to the bank and Not free yet.",
      "Check Shopify Payments per store: Pending, On the way to bank, Paid out (30 days), Fees (30 days) and Last payout.",
      "Under Bank accounts, type the name and the amount in EUR and click Add. Click an amount to update it.",
      "For PayPal, Whale Checkout or Other without a live link, click \"No live link: type in the balance\" and type it in.",
      "Look at Daily cash flow: money in against ad spend, COGS, refunds and fees per day. Click \"Show … more days\" for the full 30 days.",
    ],
    parts: [
      {
        title: "Whop and payouts",
        steps: [
          "The Whop box shows Available (withdrawable), Pending, Reserve (Whop holds this back) and Total.",
          "Sent from Whop to your bank (last 60 days): each payout, and whether it is in your bank, on the way, or failed (money back in Whop).",
          "Recent Shopify Payments payouts: every payout of the last 30 days. Orange means not paid yet.",
        ],
      },
    ],
    watch: [
      "The bank balance is typed in, not live. A typed amount older than 7 days turns orange. Update it.",
      "An orange line \"… from Whop reached your bank after you last typed in the bank balance\" means the bank number is too low. Type in the new bank balance.",
      "\"30-day estimate\" next to a store means Shopify Payments could not be read live. Older unpaid sales may be missing.",
      "\"first payout on hold at Shopify\": Shopify has not paid that store yet. The money is already in the balance.",
      "PayPal \"estimate from orders\" is not the real balance. Type in today's PayPal balance once to make it exact.",
      "Not free yet is money you can't use yet: Shopify pending, Whop pending and reserve, PayPal held.",
      "Whop money only counts for stores with a Whop account connected here. An orange line names any store that took Whop payments without one.",
    ],
    connects: [
      { label: "Profit & Loss", href: "/profit-loss", why: "profit on paper; this page shows the cash" },
      { label: "Disputes / Chargebacks", href: "/disputes", why: "open disputes can hold money back" },
      { label: "Real Results", href: "/real-results", why: "the month's income minus every bill" },
    ],
    shots: [
      {
        src: "/guides/cashflow-1.jpg",
        caption: "Cashflow & Balance, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 28.4 }, { n: 2, x: 2.4, y: 39.5 }, { n: 3, x: 2.4, y: 48.9 }, { n: 4, x: 2.4, y: 63.6 }, { n: 5, x: 4.5, y: 77.2 }, { n: 7, x: 58.9, y: 55 }],
      },
      {
        src: "/guides/cashflow-2.jpg",
        caption: "Cashflow & Balance, scrolled down.",
        marks: [{ n: 6, x: 2.4, y: 20.4 }, { n: 8, x: 4.5, y: 32.8 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/supplier-costs": {
    what: "What we pay the supplier per product (COGS), from ShipGoods, against the sale price. Goal: COGS is 28–32% of the sale price. Open it to find products that cost too much and ask the supplier for a lower price.",
    steps: [
      "Read the tiles: Products, Avg COGS per unit (USD), COGS% on target, COGS% alerts and Break-even ROAS (avg). Click a tile to see only those products.",
      "Open the box \"… products with COGS above 32%\". Each line shows Why (the variants and their COGS%) and Fix (the target cost to ask for).",
      "Click Show to read the message for the supplier, or Copy message. Send it, then click Mark as sent.",
      "When the supplier answers about a product, tick its line. It leaves the message and is also ticked on the To-do list.",
      "Click Show in table next to a line to see that store's products with a COGS% alert.",
      "In the box \"… products need action\", click a label to filter: above 32% / below 28%, prices not matching the quote, or volume discount.",
      "Filter with Store and Alerts, and Sort by Quantity, Total COGS, COGS% or Cost changes most.",
      "Click a row to see its orders, total COGS, lowest and highest cost, quoted price, last order and the next step.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Units (30 days): units shipped through ShipGoods in the last 30 days.",
          "Sale price: the average price in the store's own currency. Avg cost (USD): what ShipGoods charged per unit.",
          "COGS%: green at 28–32%, orange just outside (25–28% or 32–35%), red further out.",
          "BE ROAS: the ROAS where the product makes no profit. Your ROAS must be higher.",
          "Status: OK, High (above 32%) or Low (below 28%). Action: COGS, Price (above the quote) or Discount (volume).",
        ],
      },
    ],
    watch: [
      "A red \"above 40%\" line is urgent. First ask the supplier. If they can't get close, ask a second supplier for a quote. Only then raise the price or draft the product.",
      "Below 28% is not good news by itself. The supplier price may be wrong. Check it.",
      "Costs are in USD. Sale prices are in the store's currency and converted before COGS% is worked out.",
      "This page only has ShipGoods data. Orders of the stores that moved to USAdrop (W&F from #1133, C&C from #1064, S&A from #51037, Helen Downey all) are not in it.",
      "The target price in the message is the cost that gives 30% COGS at today's sale price.",
    ],
    connects: [
      { label: "COGS Invoices", href: "/cogs-invoices", why: "each charge against the quote, order by order" },
      { label: "Price Deductions", href: "/price-deductions", why: "ask for a volume price at 20 and 60 units" },
      { label: "Profit & Loss", href: "/profit-loss", why: "a lower cost shows up there as more profit" },
      { label: "To-do", href: "/todos", why: "the same COGS lines, ticked in both places" },
    ],
    shots: [
      {
        src: "/guides/supplier-costs-1.jpg",
        caption: "Supplier Costs, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 36.2 }, { n: 2, x: 4.5, y: 60.1 }, { n: 3, x: 78.8, y: 67.5 }, { n: 4, x: 3.8, y: 74.6 }, { n: 5, x: 89.9, y: 74.4 }],
      },
      {
        src: "/guides/supplier-costs-2.jpg",
        caption: "Supplier Costs, scrolled down.",
        marks: [{ n: 6, x: 2.4, y: 14.9 }, { n: 7, x: 1.6, y: 21.9 }, { n: 8, x: 2.0, y: 32.9 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/cogs-invoices": {
    what: "Every ShipGoods charge per order, compared with our quote. The quote is the ShipGoods quotation sheet, or else the launch sheet COG $. Any charge above or below the quote is marked, so you can tell the supplier.",
    steps: [
      "Read the tiles: Invoices (30 days), Total charged (30 days), Charged above quote and ShipGoods balance (USD).",
      "Click Charged above quote to see only those invoices. Click it again to see all.",
      "In the box \"Message the supplier: …\", each store has one line with how many orders were above or below the quote and by how much.",
      "Click Show to read the message, or Copy message. Send it on WhatsApp, then tick the box. The line turns green: \"Sent to supplier\".",
      "Filter by Store, or tick Only show \"not as quoted\" to see orders charged above or below the quote.",
      "Click a row to open Products in this order: quantity, unit cost, the quote per item and the sale price.",
      "Check the Status pill: Above quote, Below quote, As quoted, Partly quoted, No quote in sheet or No quote sheet.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Product total and Discount: the order's product cost and any discount ShipGoods gave.",
          "Charged: what ShipGoods charged for the items that have a quote. \"of $… invoice\" shows the full invoice when it is different.",
          "Quoted: our quote × quantity, for the items with a quote.",
          "Difference: charged minus quoted. Plus (+) means we paid more than the quote. Red above $0.50.",
        ],
      },
    ],
    watch: [
      "The quote should always be right. Above quote: ask for the difference back as a credit. Below quote: ask which one is right, the quote or the bill.",
      "An item counts as above or below the quote only when it differs by more than $0.50 and more than 3% per unit.",
      "No quote in sheet: add the product to the quotation sheet or the launch sheet. Until then the P&L uses what ShipGoods billed.",
      "The P&L uses the quote, not the bill, for every item that has a quote.",
      "This page only has ShipGoods data. Orders of the stores that moved to USAdrop (W&F from #1133, C&C from #1064, S&A from #51037, Helen Downey all) are not here.",
      "The table shows the first 100 invoices. Use the filters to find older ones.",
    ],
    connects: [
      { label: "Profit & Loss", href: "/profit-loss", why: "the quoted cost becomes Cost of goods there" },
      { label: "Supplier Costs", href: "/supplier-costs", why: "the same data per product, with COGS%" },
      { label: "Price Deductions", href: "/price-deductions", why: "an agreed lower price should show up in the next charges" },
    ],
    shots: [
      {
        src: "/guides/cogs-invoices-1.jpg",
        caption: "COGS Invoices, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 38.4 }, { n: 2, x: 52.9, y: 38.4 }, { n: 3, x: 4.5, y: 57 }, { n: 4, x: 86.0, y: 64.3 }, { n: 5, x: 1.6, y: 81.8 }, { n: 6, x: 2.0, y: 91.5 }, { n: 7, x: 86.4, y: 91.5 }],
      },
    ],
    when: "When the orange price banner shows",
    who: "Owner / team",
  },
  "/refund-report": {
    what: "How much money went back to customers per store, as a share of revenue (goal: under 5%). Also why they got it and which products cause it. Amounts come from Shopify, reasons from the CS refund log.",
    steps: [
      "Pick the Period at the top right: 7 days, 30 days or 90 days.",
      "Read the tiles: Refund rate, Refunded, Logged by CS and Top reason. The refund rate turns red above 5%.",
      "Check Refund rate per store. A red pill means the store is above 5%. An orange Logged by CS number means some refunds have no reason yet.",
      "Read Why customers get refunded: each reason with the number of refunds, % of all, full refunds and value in EUR.",
      "Read Most refunded products: the 25 products with the most refunds, with every reason.",
      "Scroll to Refunds in Shopify without a reason. Click Log it on each line to log the reason on Refunds.",
    ],
    watch: [
      "Look at the value, not only the count. A few full refunds can cost more than many small ones.",
      "Many quality refunds on a product: check the supplier. Many sizing refunds: fix the size chart. Many fulfilment or shipping refunds: talk to the supplier or agent.",
      "The rate uses all Shopify refunds. Reasons and products only know what CS logged. A refund without a reason is in the rate, but not in the reasons.",
      "Store credit is not in this report. No money left the company.",
      "Refund amounts come from Shopify every hour. Each store's rate uses its own currency; the total is in EUR.",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "log the reason for a refund (Log it opens it)" },
      { label: "Quality Checks", href: "/quality-checks", why: "products with too many quality refunds" },
      { label: "Risky Products", href: "/risky-products", why: "products with many complaints this week" },
      { label: "Profit & Loss", href: "/profit-loss", why: "what the refunds do to profit" },
    ],
    shots: [
      {
        src: "/guides/refund-report-1.jpg",
        caption: "Refund Report, top of the page.",
        marks: [{ n: 1, x: 90.0, y: 10.2 }, { n: 2, x: 4.5, y: 28.4 }, { n: 3, x: 4.5, y: 50.5 }, { n: 4, x: 4.5, y: 88.6 }, { n: 5, x: 52.9, y: 88.6 }],
      },
      {
        src: "/guides/refund-report-2.jpg",
        caption: "Refund Report, scrolled down.",
        marks: [{ n: 6, x: 0.9, y: 77.3 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },

  // ---- Customer service ----
  "/inbox-queue": {
    what: "All CommsLayer tickets from every store in one list, most urgent first. Open it to see who is waiting on us, so every customer gets a first reply within 2 hours.",
    steps: [
      "The list opens on \"Waiting on us\": tickets where the customer wrote last and we did not reply yet. Waiting tickets come first, then P1 before P2 and P3, then the longest wait.",
      "Click a tile to see only those tickets: Open tickets, Waiting on us, Too late (SLA) or P1 open. Click it again to see all.",
      "Filter by Store, Priority or State, or search a customer, order number or subject.",
      "Start at the top. Click the blue #number to open the ticket in CommsLayer and reply there.",
      "Click a row to open the ticket note. You see the customer's last message.",
      "Fill in what you know: Store, Priority (only if the automatic one is wrong), Owner, Order number, Playbook case (for example D6 or E4) and Product.",
      "Is it a complaint about the product itself? Tick \"Product complaint\". Product and Store must be filled in, or Save stays grey.",
      "Write a short Note and click Save. Click Refresh to load the newest tickets.",
    ],
    parts: [
      {
        title: "The columns and badges",
        steps: [
          "Priority: P1 = chargeback, dispute, bank, lawyer or AMEX. P2 = cancel, address change, not received, wrong, missing or defective item. P3 = everything else. \"·set\" means someone set it by hand.",
          "Waiting: how long the customer has been waiting. Yellow = waiting, red = over 2 hours. \"replied\" means we answered and the ticket is still open. \"checking…\" means the ticket is not loaded yet.",
          "Under the subject: the reason, the CommsLayer labels, the order number and a red \"Product complaint\" badge when you ticked it.",
          "A small \"↩ amount\" next to the order means a refund is already logged for it. ✓ = refunded in Shopify, ⏳ = pending, ✗ = still to refund. Click it to open that refund.",
          "Owner: the team member who handles the ticket.",
        ],
      },
    ],
    watch: [
      "Our goal is a first reply within 2 hours. The websites promise 24 hours, but we hold ourselves to 2.",
      "P1 tickets: check Disputes / Chargebacks first. Never refund while a chargeback is open. The CS Manager handles it.",
      "\"Still loading\" in blue: CommsLayer allows 60 calls a minute, so big inboxes load in batches. Until it is done, \"Waiting on us\" only counts the tickets checked so far.",
      "The page only reads CommsLayer. You still reply, tag and close tickets in CommsLayer itself.",
      "A complaint that is not saved never reaches Risky Products. If you see \"the ticket note was not saved\", try again.",
      "The priority comes from a word rule. If it is wrong, set it by hand on the ticket.",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "log the refund the ticket ends in" },
      { label: "Store Credit", href: "/store-credit", why: "log the store credit the customer accepted" },
      { label: "Risky Products", href: "/risky-products", why: "tickets marked \"Product complaint\" count there" },
      { label: "Disputes / Chargebacks", href: "/disputes", why: "check this first for every P1 ticket" },
      { label: "Workflows", href: "/workflows", why: "the step-by-step for each case" },
    ],
    shots: [
      {
        src: "/guides/inbox-queue-1.jpg",
        caption: "Inbox Queue, top of the page. Customer names and subjects are blurred.",
        marks: [{ n: 1, x: 21.9, y: 28.4 }, { n: 2, x: 4.5, y: 28.4 }, { n: 3, x: 1.6, y: 46.3 }, { n: 4, x: 2.0, y: 56.5 }, { n: 5, x: 64.1, y: 62.5 }, { n: 8, x: 92.9, y: 9.7 }],
      },
    ],
    when: "Start of shift, then every 2 hours",
    who: "CS",
  },
  "/refunds": {
    what: "The log of every refund, with the exact reason. CS logs the refund here; the Owner then does it in Shopify. The dashboard checks Shopify that every logged refund really went out, and the Refund Report and Quality Checks use the reasons to see which products cause refunds.",
    steps: [
      "Customer gets store credit, not money? Stop and use the Store Credit page instead.",
      "Step 1, Find the order: pick the Store, type the order number and click Find. Tick the product(s) the refund is for.",
      "See a red box about an open bank dispute? Stop. Never refund it. Go to Disputes / Chargebacks.",
      "Step 2, What exactly went wrong: pick the reason from the list. Then write which product (size and colour), what is wrong, the proof and what you agreed. At least 30 characters.",
      "Step 3, How much: pick the Refund type and the Percentage. The Refund amount is worked out for you. Tick the threat box only for a real chargeback, bank or lawyer threat.",
      "Step 4: paste the CommsLayer conversation link, write your name and click Log refund. Don't refund it yourself.",
      "Owner, every day: click the red tile \"Not refunded in Shopify yet\". Refund each one in Shopify. The dashboard sees it and turns it green.",
      "Every day: click \"Needs exact reason\" above the list and fix those rows (open the row, change the reason or note, Save changes).",
    ],
    parts: [
      {
        title: "How much do they get?",
        steps: [
          "Broken, damaged, wrong item, wrong size sent, never arrived, missing or no tracking: full refund (or a new one sent). The page says \"This problem gets the full remedy\". No ladder.",
          "Anything else (changed mind, too big, too small, late): use the goodwill ladder. The percentage buttons change to 10%, 20% and 30%.",
          "Stage 1 = 10% refund OR 60% store credit. Stage 2 = 20% OR 80%. Stage 3 = 30% OR 100%. Go up a stage only after the customer says no. More than Stage 3: ask the Owner.",
          "Sent back within 30 days of delivery: full refund. We don't do exchanges: the customer sends it back and orders again.",
          "Threat box ticked: the type becomes a full refund and the Owner refunds it in full first.",
        ],
      },
      {
        title: "The Status column",
        steps: [
          "✓ Refunded · verified: Shopify shows the refund. Done.",
          "⏳ Refund pending · verified: the refund is in Shopify and on its way.",
          "✗ Not refunded yet: the Owner still has to refund it in Shopify.",
          "◐ Partly refunded: only part went out. The Owner refunds the rest.",
          "⏳ Said refunded · verifying: someone clicked \"✓ I refunded it\" and we wait for Shopify.",
          "⚠ Not verified: said refunded 3+ days ago, but Shopify still doesn't show it. Check Shopify or Whop.",
          "? Can't check: the order is not in Shopify (Shopify only shows the last 60 days). Check it by hand.",
        ],
      },
      {
        title: "The rest of the page",
        steps: [
          "Refunded (last 30 days): the total in EUR and the refund rate against revenue. Red above 5%.",
          "Most common reason (30 days): click it to see every reason with its share and value. Click a reason to read each refund.",
          "Per store: refunds, refunded amount, revenue, refund rate and \"Still to refund\" per store. Click a store's \"Still to refund\" to see only those.",
          "Net loss: for a full refund, the refund plus the cost of goods we did not get back. For a partial refund, just the refund.",
          "Click a row to edit it, add photos or a PDF as evidence (max 4 MB), see the Shopify check and the history of every change.",
          "\"✓ I refunded it\": only when the money went out somewhere Shopify can't see, for example Whop or PayPal.",
        ],
      },
    ],
    watch: [
      "CS never refunds in Shopify. CS logs; the Owner refunds. Tell the customer \"Your refund is being processed\".",
      "Goodwill is not a reason. Pick the real problem. \"Other\" is only for when nothing in the list fits.",
      "Never use the goodwill ladder for defects, wrong items, non-delivery, legal remedies or open disputes.",
      "Always click Find. Without it the products are not linked and the dashboard can't check the refund in Shopify.",
      "Logging a second refund on the same order asks if it is an extra refund. Click Cancel if you only wanted to change the first one, then open that row.",
      "Customer paid in another currency? Type the shop currency here. The hint under the amount shows what to type on Shopify's refund screen.",
      "Delete asks you to confirm first. Only delete a row that was logged by mistake.",
    ],
    connects: [
      { label: "Refund Report", href: "/refund-report", why: "all refund money by cause; \"Log it\" there opens this form filled in" },
      { label: "Store Credit", href: "/store-credit", why: "when the customer takes credit instead of money" },
      { label: "Quality Checks", href: "/quality-checks", why: "quality refunds per product come from here" },
      { label: "Risky Products", href: "/risky-products", why: "product complaints from this log" },
      { label: "Disputes / Chargebacks", href: "/disputes", why: "orders with an open bank dispute are handled there" },
    ],
    shots: [
      {
        src: "/guides/refunds-1.jpg",
        caption: "Refunds, top of the page.",
        marks: [{ n: 3, x: 11.0, y: 48.2 }, { n: 7, x: 4.5, y: 28.4 }],
      },
      {
        src: "/guides/refunds-2.jpg",
        caption: "Refunds, scrolled down.",
        marks: [{ n: 2, x: 4.1, y: 10.6 }, { n: 4, x: 4.1, y: 29 }, { n: 5, x: 4.1, y: 57.9 }, { n: 6, x: 2.4, y: 79.2 }, { n: 8, x: 37.2, y: 96.9 }],
      },
    ],
    when: "After every refund; check the red count once a day",
    who: "CS logs, the Owner refunds",
  },
  "/store-credit": {
    what: "The log of every store credit we gave instead of money back. Store credit keeps the money in the company. This page tracks each credit and whether the customer used it.",
    steps: [
      "First make the gift card or discount code in Shopify.",
      "Pick the Store and the Date. Type the order number and click Find: the customer email and order total fill in.",
      "Pick the Reason: what exactly went wrong.",
      "Pick the Percentage of purchase. The buttons 60%, 80% and 100% are the store credit side of the goodwill ladder. The Credit amount is worked out for you.",
      "Type the gift card or code, paste the CommsLayer conversation link and write the exact problem and what was agreed.",
      "Write your name and click Log store credit.",
      "Later, when the customer has used it, set the Status in the list to Used.",
    ],
    parts: [
      {
        title: "The tiles and the list",
        steps: [
          "Logged (last 30 days) and Value given (last 30 days): click either to see only the credits from the last 30 days.",
          "Not used yet: credits the customer still has, with their value. Click to see only those.",
          "Used: credits the customer spent. Click to see only those.",
          "Filter the list by Store or Status (Not used yet, Used, Expired). Change a credit's status with the pill in the Status column.",
        ],
      },
    ],
    watch: [
      "Goodwill ladder: Stage 1 = 60% store credit OR 10% refund. Stage 2 = 80% OR 20%. Stage 3 = 100% OR 30%. The customer picks one option per stage. Go up only after a no. Beyond Stage 3 needs the Owner.",
      "Never use the ladder for defects, wrong items, non-delivery, legal remedies or open disputes. Those get the full remedy on Refunds.",
      "The percentage is of the whole order total, not of one product.",
      "Make the code in Shopify before you log it here. The dashboard does not make codes.",
      "The amounts are in the store's own currency, not in EUR.",
      "Delete removes the row at once, with no \"are you sure\".",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "when the customer wants money back instead" },
      { label: "Reports", href: "/cs-reports", why: "counts store credit as a kept sale" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "the ticket where the customer accepted the credit" },
    ],
    shots: [
      {
        src: "/guides/store-credit-1.jpg",
        caption: "Store Credit, top of the page.",
        marks: [{ n: 2, x: 2.4, y: 50.9 }, { n: 3, x: 2.4, y: 60.5 }, { n: 4, x: 26.0, y: 60.5 }, { n: 5, x: 73.0, y: 60.5 }, { n: 6, x: 3.4, y: 79.7 }, { n: 7, x: 8.6, y: 87.5 }],
      },
    ],
    when: "After every store credit",
    who: "CS",
  },
  "/cs-reports": {
    what: "What CS handled, built from the Refunds and Store Credit logs. One case is one refund or one store credit. Use it to see the reasons, the stores, the product types and the team members behind the cases, and how often we kept the sale.",
    steps: [
      "Pick the Period at the top right (7, 30 or 90 days) and, if you want, one or more stores.",
      "Read the tiles: Cases, Kept the sale, Most common reason and Store credit used.",
      "Orange box about refunds with no reason? Those refunds were made in Shopify but never logged. Log them on the Refund Report with \"Log it\".",
      "Click the Cases tile to see Cases per week. Green = sale kept, red = full refund, grey = no reason logged yet.",
      "Click Kept the sale or Most common reason to jump to the tables: By reason and By store.",
      "Below them: By product type (from the products ticked on each refund) and By team member (from the \"Logged by\" name).",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Cases: refunds plus store credits.",
          "Full, Partial, Credit: how many of each.",
          "No reason: refunded in Shopify, but nobody logged why.",
          "Kept sale: the share of logged cases where the customer took store credit or a partial refund. Green at 50% or more, orange below, red at 0%.",
          "Value (EUR): all amounts, changed to EUR at the rate of that day.",
        ],
      },
    ],
    watch: [
      "This page only knows what CS logged. For the real refund rate against all revenue, use the Refund Report.",
      "Look at the reasons with the highest value, not only the highest count.",
      "A high \"Kept sale\" means the goodwill ladder works. Offer it first where it is allowed.",
      "A refund logged without clicking Find has no Shopify order linked. It can then show twice: once as logged and once under No reason.",
      "By team member only works when everyone writes their name in \"Logged by\".",
    ],
    connects: [
      { label: "Refund Report", href: "/refund-report", why: "the refund rate against all revenue, and \"Log it\" for unlogged refunds" },
      { label: "Refunds", href: "/refunds", why: "where the refund cases come from" },
      { label: "Store Credit", href: "/store-credit", why: "where the credit cases come from" },
      { label: "Quality Checks", href: "/quality-checks", why: "the products behind the quality reasons" },
    ],
    shots: [
      {
        src: "/guides/cs-reports-1.jpg",
        caption: "Reports, top of the page.",
        marks: [{ n: 1, x: 90.0, y: 10.2 }, { n: 2, x: 4.5, y: 28.4 }, { n: 4, x: 4.5, y: 50.5 }, { n: 5, x: 26.7, y: 28.4 }],
      },
      {
        src: "/guides/cs-reports-2.jpg",
        caption: "Reports, scrolled down.",
        marks: [{ n: 6, x: 4.5, y: 10.6 }],
      },
    ],
    when: "Weekly",
    who: "Owner / CS lead",
  },
  "/quality-checks": {
    what: "Two quality checks in one page. 1. Every product that reaches 5 sales gets a supplier quality check in Slack. 2. Products refunded often for quality, against units sold in the last 90 days.",
    steps: [
      "Read the tiles: Needs QC (5+ sales), QC in Slack, QC done, Flagged by complaints and Complaints: waiting on supplier. Click a tile to see only those.",
      "In Quality check after 5 sales, use the tabs Needs QC, In Slack, Done and All.",
      "A Needs QC product goes to the supplier's Slack by itself within 2 hours (08:30–20:30). Click Send to Slack to post one now, or Send next 8 now.",
      "Follow the Status: In Slack: waiting, No reply after 48h, Reply incomplete (with what is still missing) or Done: OK. Click Open thread in Slack to read it.",
      "If the photos show a problem, click Problem found. Fix it with the supplier or click Drafted.",
      "Scroll to the complaints table. Filter by Store and Level (Flagged, Watch, OK). Flagged rows are at the top.",
      "Click a row to see each complaint with date, reason, order and the conversation link.",
      "Type a note and set the follow-up: To check, Test unit ordered, Supplier contacted, Resolved or Drafted.",
    ],
    parts: [
      {
        title: "The complaints table",
        steps: [
          "Sold (90 days): units sold in Shopify. Quality refunds: refunds with reason \"Quality / defect\" or \"Not as expected / described\".",
          "Rate: quality refunds ÷ units sold.",
          "Flagged: 10%+ with 20+ units sold. Watch: 10%+ with fewer sales, or 5%+ with 2+ quality refunds.",
          "Size and Other: size/fit and other complaints. Many size complaints: check the size chart and the fit text.",
        ],
      },
    ],
    watch: [
      "The Slack check is Done when the supplier sends 5 photos plus a stitching photo or a fabric video, and answers question 8. Or when someone puts a ✅ on the post.",
      "Reminders go into the thread after 48 hours, then once a day, at most 3. After that, chase the supplier yourself.",
      "A product with few sales can show a high rate by chance. That is why Flagged needs 20 units.",
      "A flagged product: order a test unit, send the photos and order numbers to the supplier, ask for a fix or a COGS refund. If it can't be fixed, draft it.",
      "The complaints only know what was logged. Log refunds with the right reason, or the product won't show up.",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "the quality refunds come from the refund log" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "tickets marked as product complaints also count" },
      { label: "Risky Products", href: "/risky-products", why: "the same kind of problem, for the last 7 days" },
      { label: "Product Rules", href: "/product-rules", why: "draft a product that stays bad" },
    ],
    shots: [
      {
        src: "/guides/quality-checks-1.jpg",
        caption: "Quality Checks, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 37.5 }, { n: 2, x: 2.4, y: 66.5 }, { n: 3, x: 67.0, y: 77.2 }, { n: 4, x: 34.4, y: 72.1 }, { n: 5, x: 80.8, y: 77.2 }],
      },
      {
        src: "/guides/quality-checks-2.jpg",
        caption: "Quality Checks, scrolled down.",
        marks: [{ n: 6, x: 1.6, y: 77.6 }],
      },
    ],
    when: "Weekly",
    who: "Owner / CS",
  },
  "/risky-products": {
    what: "The early warning for bad products. It lists products with 2 or more complaints in the last 7 days, and every product refunded too often. Tell the supplier the same day, before the product causes more refunds.",
    steps: [
      "Read the tiles: Risky now, Supplier told, Cleared (last 30 days) and the Warning limit (2+ in 7 days).",
      "Click Risky now or Supplier told to see only those products. Click again to see all. Filter by Store if you want.",
      "Check the \"Refund rate per product\" table first: products where too many orders were refunded, sorted by money lost.",
      "In the warning list, start with the red \"Tell supplier\" rows. Click a row to see every complaint: date, reason, order, note and a link to the conversation.",
      "Click Copy supplier message and send it in the supplier WhatsApp group, with photos and order numbers.",
      "Click Mark supplier told. Log it in the inbound sheet too.",
      "Supplier fixed it, or it was a one-off? Click Clear. The product comes back when a new complaint comes in.",
    ],
    parts: [
      {
        title: "Refund rate per product",
        steps: [
          "Refund rate: refunded orders ÷ orders, for the last 30 days and all-time. The numbers in brackets are refunds / orders.",
          "Risky: more than 5% of orders refunded, with at least 10 orders and 2 refunds.",
          "Net loss: the refund plus the cost of goods we did not get back.",
          "Tick \"Show all products with refunds\" to see every refunded product, not only the risky ones.",
        ],
      },
    ],
    watch: [
      "What counts as a complaint: a refund with a product reason (bad quality, not as described, damaged, wrong item, missing item, wrong size received, too small or too big), or an Inbox Queue ticket marked \"Product complaint\".",
      "Late delivery, cancellations and changed mind do not count.",
      "One complaint per product per order. A refund and a ticket on the same order count once.",
      "A best seller shows up more often simply because it sells more. Look at the reasons, not only the number.",
      "Supplier told and no answer after 14 days? Pass it to the Supply Chain Manager.",
      "The refund rate counts ShipGoods orders plus the USAdrop orders of the Google stores (from Shopify).",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "refund reasons feed this list" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "tickets marked \"Product complaint\" count here" },
      { label: "Quality Checks", href: "/quality-checks", why: "the longer view: quality refund rate per product" },
      { label: "Drafting System", href: "/drafting-system", why: "take a product that stays bad offline" },
    ],
    shots: [
      {
        src: "/guides/risky-products-1.jpg",
        caption: "Risky Products, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 28.4 }, { n: 2, x: 28.8, y: 28.4 }, { n: 3, x: 4.5, y: 51.7 }, { n: 4, x: 38.4, y: 87.1 }],
      },
    ],
    when: "Every day",
    who: "CS",
  },
  "/price-deductions": {
    what: "Ask the supplier for a lower cost price when a product sells more. At 20 units in 30 days ask for a volume discount (tier 1), at 60 for a bigger one (tier 2). It keeps what you asked, the agreed price and the saving.",
    steps: [
      "Read the tiles: Products (5+ units in 30 days), At tier 1 (20), At tier 2 (60), Close to next tier and Saving agreed. Click a tile to see only those.",
      "Filter by Store or by Tier: Tier 2, Tier 1, Close to tier 1 or Not close yet.",
      "Read the Progress bar and pill: \"… to tier 1\", \"Tier 1 · … to tier 2\" or \"Tier 2\". A red Ask supplier status means it reached a tier and nobody asked yet.",
      "Click a row. If it is not in Slack yet, click Send to Slack now (it also goes by itself every 2 hours, 5 at a time).",
      "When a product moves up a tier, click Ask for the tier 2 price in Slack.",
      "Follow the thread: \"Slack · waiting\" or \"Slack · 1 reply\". Click it to open the thread.",
      "When the supplier answers, type the Agreed unit price (USD) and a note, then click Agreed. Or click Asked supplier or Declined.",
    ],
    watch: [
      "A supplier reply in the format \"Old price | New price | Supplier | Valid from\" sets the status to Agreed by itself. Other replies show as \"Last reply\".",
      "No reply after 48 hours: a reminder goes into the thread.",
      "Prices here are cost prices in USD, not selling prices.",
      "Saving = (average cost − agreed price) × units in the last 30 days. It changes when sales change.",
      "Units come from ShipGoods plus the USAdrop orders of W&F (from #1133), C&C (#1064), S&A (#51037) and Helen Downey (all). A USAdrop cost without a quote is the store average, marked \"estimate\". Blinky (stopped 26 Nov) is left out.",
    ],
    connects: [
      { label: "Supplier Costs", href: "/supplier-costs", why: "the same units and costs, with the 20-unit volume discount alert" },
      { label: "COGS Invoices", href: "/cogs-invoices", why: "check the next charges use the agreed price" },
      { label: "Profit & Loss", href: "/profit-loss", why: "a lower cost means more profit on every sale" },
    ],
    shots: [
      {
        src: "/guides/price-deductions-1.jpg",
        caption: "Price Deductions, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 36.2 }, { n: 2, x: 1.6, y: 54.1 }, { n: 3, x: 32.9, y: 64.3 }, { n: 4, x: 2.0, y: 63.5 }, { n: 6, x: 77.0, y: 64.3 }, { n: 7, x: 70.3, y: 70.3 }],
      },
    ],
    when: "Weekly",
    who: "Owner / team",
  },
  "/disputes": {
    what: "Bank disputes and chargebacks from Shopify Payments for every store, with the deadline to respond. Miss the deadline and the case is lost.",
    steps: [
      "Read the tiles: Action needed, Waiting, Won (90 days) and Lost (90 days). Click Action needed to see only the cases we must answer.",
      "Work by Deadline, nearest first. A red deadline means 3 days or less.",
      "Check the Type: Inquiry (blue) or Chargeback (red), then the Reason and the Amount.",
      "Click a row. Choose Fight (submit evidence), Accept, or for an inquiry Full refund (inquiry).",
      "For a chargeback, click Build evidence pack. Read it, click Write response with Claude, fill in every [CS: …] line, then click Save to Shopify (does not submit).",
      "Open the order in Shopify, upload the files from the list, check the text and click Submit response there.",
      "Back here, tick the evidence you sent, add a note and click Evidence sent.",
      "Check Dispute rate per store at the top: disputes ÷ orders in the last 90 days.",
    ],
    watch: [
      "Chargeback: never refund. Shopify would pay the money out twice. Send evidence instead.",
      "Inquiry: a full refund closes it. A partial refund can still become a full chargeback. The CS Manager decides.",
      "A dispute rate of 0.65% or more turns red. Card companies start watching a store at about 0.65–1%.",
      "Save to Shopify fills in the form but does not submit it. You must click Submit response in Shopify.",
      "Lumé's Whop payments and PayPal disputes are not in this list.",
      "After a customer threatens a chargeback, watch for a dispute for 120 days.",
      "A warning about read_shopify_payments_disputes means reason, amount and deadline are missing for that store. The list then uses the order status.",
    ],
    connects: [
      { label: "Refunds", href: "/refunds", why: "a refund problem that isn't solved can become a dispute" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "fast answers prevent most chargebacks" },
      { label: "Cashflow & Balance", href: "/cashflow", why: "disputed money is held back" },
    ],
    shots: [
      {
        src: "/guides/disputes-1.jpg",
        caption: "Disputes / Chargebacks, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 28.4 }, { n: 2, x: 59.5, y: 90.7 }, { n: 8, x: 4.5, y: 47.1 }],
      },
      {
        src: "/guides/disputes-2.jpg",
        caption: "Disputes / Chargebacks, scrolled down.",
        marks: [{ n: 3, x: 14.8, y: 10.5 }, { n: 4, x: 2.0, y: 15.7 }],
      },
    ],
    when: "Every day",
    who: "CS manager",
  },

  // ---- Supply chain ----
  "/order-issues": {
    what: "ShipGoods orders from the last 30 days that have a problem: a wrong address or stuck in processing. Fix them before the customer asks where the order is.",
    steps: [
      "Read the blue line at the top: which Google stores USAdrop ships now. Their newer orders are not on this page.",
      "Read the tiles: Open issues, Address errors, Stuck (over 48h) and Waiting for quote.",
      "Click Address errors or Stuck (over 48h) to see only those. Click again, or click Open issues, to see all.",
      "Filter by Store or Status if you want.",
      "Address error: fix the address in the ShipGoods dashboard.",
      "Stuck: contact ShipGoods support and ask why the order is not processed.",
      "Check \"Issues by store\" at the bottom: one store with many issues points to a store or supplier problem.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Status: Address error (red) or Waiting to be processed (amber).",
          "Problem: \"Address validation failed\", \"Awaiting processing\", \"Slow\" (waiting over 2 days) or \"Stuck\" (waiting over 3 days).",
          "Amount: the product total in USD.",
          "Time since order: orange after 48 hours, red after 72 hours.",
          "A small \"↩ amount\" next to the order means a refund is already logged for it. Click it to open that refund.",
          "Issue rate per store: red above 10%.",
        ],
      },
    ],
    watch: [
      "This page only has ShipGoods data. Lumé ships through ShipGoods. W&F from #1133, C&C from #1064, S&A from #51037 and Helen Downey (all orders) ship through USAdrop, so those orders are not here.",
      "An order with a logged refund may not need fixing. Check the refund badge before you contact ShipGoods.",
      "Waiting for quote is only a count. Those orders are not in the list.",
      "Refresh can still show numbers up to 10 minutes old.",
    ],
    connects: [
      { label: "Supplier Cases", href: "/supplier-cases", why: "the same problems grouped per store, with what to do" },
      { label: "Shipments", href: "/shipments", why: "orders that did ship, with tracking" },
      { label: "Fulfillment Risks", href: "/fulfillment-risks", why: "low stock and shipping health per store" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "the customer may already be asking about the order" },
    ],
    shots: [
      {
        src: "/guides/order-issues-1.jpg",
        caption: "Order Issues, top of the page.",
        marks: [{ n: 1, x: 1.7, y: 26 }, { n: 2, x: 4.5, y: 36.2 }, { n: 3, x: 28.8, y: 36.2 }, { n: 4, x: 1.6, y: 52.3 }, { n: 6, x: 51.0, y: 36.2 }],
      },
      {
        src: "/guides/order-issues-2.jpg",
        caption: "Order Issues, scrolled down.",
        marks: [{ n: 5, x: 42.3, y: 16.6 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/supplier-cases": {
    what: "All supplier problems in one list, grouped per store: products charged above the quote, wrong addresses and stuck orders. Built from ShipGoods orders and invoices. Use it to know what to ask the supplier today.",
    steps: [
      "Read the tiles: Open cases, High priority, Medium priority and Overcharged products.",
      "Click High priority first. Click again to see all.",
      "Filter by Store or Type if you want.",
      "Read each case: the Problem, how many orders it affects and What to do.",
      "Address: fix the address in the ShipGoods dashboard. Stuck: contact ShipGoods support.",
      "Overcharged: click the Overcharged products tile to jump to the product list. Ask the supplier for the quoted price, or update the quote if the new price is right.",
      "Click Refresh after you fixed something.",
    ],
    parts: [
      {
        title: "How a case gets its priority",
        steps: [
          "Address: 3 or more wrong addresses in one store is high, fewer is medium.",
          "Stuck: 5 or more orders waiting over 48 hours in one store is high, fewer is medium.",
          "Overcharged: 3 or more overcharged products in one store is high, fewer is medium.",
        ],
      },
      {
        title: "Overcharged products",
        steps: [
          "A product is overcharged when ShipGoods charged on average more than $0.50 above the quote in the launch sheet.",
          "Avg. COGS: what we paid per unit on average, in USD.",
          "Quoted price: the price we agreed, in USD.",
          "COGS %: cost as a share of the sale price. Red above 32%.",
          "Qty (30 days): units sold in the last 30 days. The list shows the first 20 products.",
        ],
      },
    ],
    watch: [
      "This page only has ShipGoods data. Google store orders shipped by USAdrop are not here (see the blue line at the top).",
      "For Overcharged cases, \"Orders affected\" is really the number of units, not orders.",
      "ShipGoods has no ticket system we can read. Cases you open by hand with the supplier are not shown here.",
      "A case disappears by itself once the problem is gone from ShipGoods. There is nothing to tick off.",
    ],
    connects: [
      { label: "Order Issues", href: "/order-issues", why: "every single order behind the address and stuck cases" },
      { label: "Supplier Costs", href: "/supplier-costs", why: "cost per product and quote" },
      { label: "Price Deductions", href: "/price-deductions", why: "ask for a lower price when a product sells a lot" },
      { label: "COGS Invoices", href: "/cogs-invoices", why: "the invoices the overcharge check reads" },
    ],
    shots: [
      {
        src: "/guides/supplier-cases-1.jpg",
        caption: "Supplier Cases, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 36.2 }, { n: 2, x: 28.8, y: 36.2 }, { n: 3, x: 1.6, y: 52.3 }, { n: 4, x: 26.6, y: 57.5 }, { n: 5, x: 73.0, y: 61.9 }, { n: 6, x: 77.2, y: 36.2 }, { n: 7, x: 92.9, y: 9.7 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/shipments": {
    what: "Orders ShipGoods has shipped in the last 30 days, with their tracking numbers. Open it when a customer asks where their order is.",
    steps: [
      "Read the blue line at the top: Google store orders shipped by USAdrop are not on this page.",
      "Pick the Store with the Store filter. Pick a Carrier if you want.",
      "Find the order number in the list. It is sorted with the newest update first.",
      "Click the tracking number to open the carrier's tracking page. Send that link to the customer.",
      "Click a row to see when the order was created and any extra tracking numbers (an order can ship in more than one parcel).",
      "Click the Carriers tile to see how many shipments each carrier has.",
    ],
    watch: [
      "There is no search box. Use the Store filter and look for the order number, or use Ctrl+F in your browser.",
      "The list shows at most 100 shipments. Use the filters to find older ones.",
      "\"Shipped on\" is the last time ShipGoods updated the order, not always the day it left the warehouse.",
      "Value and Total value are in USD.",
      "Not in the list? It may not be shipped yet (check Order Issues), be older than 30 days, or be shipped by USAdrop.",
      "A small \"↩ amount\" next to the order means a refund is already logged for it.",
    ],
    connects: [
      { label: "Order Issues", href: "/order-issues", why: "orders that did not ship because of a problem" },
      { label: "Inbox Queue", href: "/inbox-queue", why: "reply to the customer who asked" },
      { label: "Refunds", href: "/refunds", why: "log a refund for an order that never arrived" },
    ],
    shots: [
      {
        src: "/guides/shipments-1.jpg",
        caption: "Shipments, top of the page. Tracking numbers are blurred.",
        marks: [{ n: 1, x: 1.7, y: 26 }, { n: 2, x: 1.6, y: 52.3 }, { n: 3, x: 33.6, y: 57.5 }, { n: 4, x: 43.4, y: 61.9 }, { n: 5, x: 2.0, y: 66.5 }, { n: 6, x: 75.3, y: 36.2 }],
      },
    ],
    when: "When a customer asks where their order is",
    who: "CS",
  },
  "/fulfillment-risks": {
    what: "Things that may cause shipping problems: products with low or no stock at ShipGoods, products not updated for a long time, and stores with many order issues. Use it to act before orders get stuck.",
    steps: [
      "Read the tiles: High risk products, Medium risk products, Issue rate (last 30 days) and ShipGoods balance.",
      "Click High risk products to jump to the product list with only those. Click again to see all. The All, High and Medium buttons above the list do the same.",
      "For each high risk product: ask the supplier for stock, or take the product offline in the store.",
      "Click Issue rate to jump to \"Shipping health per store\". Click a red Issues number to see the orders behind it.",
      "Fix those orders on Order Issues: addresses in the ShipGoods dashboard, stuck orders with ShipGoods support.",
      "Check the balance. If a warning shows the balance is below -500 USD, top it up so orders are not delayed.",
    ],
    parts: [
      {
        title: "How risk is set",
        steps: [
          "High: out of stock, or 5 units or less.",
          "Medium: 20 units or less, or not updated by ShipGoods for 30+ days.",
          "Store health: At risk above 10% issues, Watch with any issue, Healthy with none.",
          "Issue rate = (wrong addresses + orders waiting to be processed) ÷ all orders in the last 30 days.",
        ],
      },
    ],
    watch: [
      "This page only has ShipGoods data. Google store orders shipped by USAdrop are not here (see the blue line at the top).",
      "\"Stuck orders\" on this page counts every order waiting to be processed, also new ones. On Order Issues, stuck means waiting over 48 hours.",
      "The product list is ShipGoods' whole catalogue, not one store. It shows at most 50 products.",
      "\"Active stores ... of 5\" is a fixed number, not the real count of stores we have.",
      "Price per unit and the balance are in USD.",
    ],
    connects: [
      { label: "Order Issues", href: "/order-issues", why: "fix the address and stuck orders" },
      { label: "Supplier Cases", href: "/supplier-cases", why: "the same problems with what to do" },
      { label: "Product Confirmations", href: "/product-confirmations", why: "questions from ShipGoods about a product" },
    ],
    shots: [
      {
        src: "/guides/fulfillment-risks-1.jpg",
        caption: "Fulfillment Risks, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 36.2 }, { n: 4, x: 52.9, y: 36.2 }, { n: 5, x: 54.2, y: 73.7 }, { n: 6, x: 77.2, y: 36.2 }],
      },
      {
        src: "/guides/fulfillment-risks-2.jpg",
        caption: "Fulfillment Risks, scrolled down.",
        marks: [{ n: 2, x: 3.6, y: 10.6 }, { n: 3, x: 2.2, y: 28.6 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/product-confirmations": {
    what: "A to-do list of supplier questions about a product (ship it, which size, find the exact item) that need our answer. Open it when the supplier asks something, so no order waits.",
    steps: [
      "Click a tile to see only those: Waiting for reply, Replied or Shipped. Click Total to see all. The buttons above the list do the same.",
      "When the supplier asks something, click + Add question.",
      "Fill in the PID (product ID), Store, Product name, Variant (colour / size) and What the supplier asked. Click Add. It shows as Needs reply.",
      "Click Reply on the card, type your answer and click Save (or press Enter). It moves to Replied.",
      "Send the same answer to the supplier yourself.",
      "When the supplier has shipped it, click Mark shipped.",
      "Made a mistake? Click Reopen to put it back on Needs reply.",
    ],
    watch: [
      "Saving a reply here does not send it to the supplier. Send it yourself.",
      "The supplier question is in orange, our reply is in green.",
      "The ✕ deletes a question after you confirm. It can't be undone. Use Reopen if you only want to change the status.",
      "Write the PID and the exact variant, so the team knows which product it is.",
    ],
    connects: [
      { label: "Supplier Cases", href: "/supplier-cases", why: "bigger problems with the supplier" },
      { label: "Shipments", href: "/shipments", why: "check that the product really shipped" },
      { label: "Order Issues", href: "/order-issues", why: "when the question is about a customer's order" },
    ],
    shots: [
      {
        src: "/guides/product-confirmations-1.jpg",
        caption: "Product Confirmations, top of the page.",
        marks: [{ n: 1, x: 26.7, y: 28.4 }, { n: 2, x: 90.0, y: 9.7 }],
      },
    ],
    when: "When ShipGoods asks something",
    who: "Team",
  },

  // ---- Team ----
  "/advisor": {
    what: "The dashboard checks its own data, refreshes and setup. Each card is something missing or broken right now, with what to do and why it matters.",
    steps: [
      "Read the tiles: High priority, Medium priority and Low priority. Click one to see only those cards; click it again for all.",
      "Or use the Priority filter. The count on the right shows how many problems are listed.",
      "Start with the red High cards. Each card has a priority, a type (Data, Automation, Dashboard, Tracking or Security), the problem and Why it matters.",
      "Do what the blue What to do box says.",
      "Click Hide on a card you have handled or can't fix now.",
      "Open the page again later. A fixed problem no longer shows.",
    ],
    watch: [
      "Hide only lasts until you leave the page. A hidden card comes back on your next visit if the problem is still there.",
      "\"The data refresh hasn't run in over a day (it should run every hour)\" is the most important card: every number on the dashboard is getting older.",
      "\"Store: no revenue since …\" with ads still spending means either sales are missing or the ads don't convert. Check the orders in Shopify.",
      "\"No session data\" only means CVR is empty for that store. Profit is not affected.",
      "The checks run when you open the page. The time of the check is at the top.",
    ],
    connects: [
      { label: "Workflows", href: "/workflows", why: "the refresh history and the automatic jobs" },
      { label: "Refunds", href: "/refunds", why: "fix the refund reasons when the CS log is empty" },
      { label: "Competitors", href: "/competitors", why: "fix or set to dead a store whose scan failed" },
      { label: "Store Settings", href: "/store-settings", why: "connections that feed the numbers" },
    ],
    shots: [
      {
        src: "/guides/advisor-1.jpg",
        caption: "Advisor, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 28.4 }, { n: 2, x: 1.6, y: 44.4 }, { n: 3, x: 2.4, y: 51.4 }, { n: 4, x: 3.2, y: 60.8 }, { n: 5, x: 93.0, y: 51.7 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/team-hub": {
    what: "Who is working, how many hours, how active they are and their tasks, from Hubstaff. Plus the OnlineJobs.ph Timeproof hours next to Hubstaff, to check the hours we pay for.",
    steps: [
      "Read the tiles: Team members, Online now, Hours today and Hours this week. Click Online now to see only the people online; click it again for everyone.",
      "In Members, filter by Role or Status (online or offline).",
      "Read a row: Status, Role, Today (hours), Activity %, This week, Tasks and Last active.",
      "Open Tasks to see the open Hubstaff tasks with project, who it's assigned to, status and due date. The projects are listed below them.",
      "Scroll to OnlineJobs.ph Timeproof. Pick the month (and the worker), and compare the OnlineJobs.ph hours per day with Hubstaff.",
      "No hours for a month? Click Import hours and follow the 3 steps: copy the Timeproof page, click Read paste, check the days, type the Worker name and click Save.",
      "Click Refresh to load the newest Hubstaff data now.",
    ],
    parts: [
      {
        title: "The colours",
        steps: [
          "Activity %: green from 70%, amber 40% to 69%, red under 40%.",
          "Timeproof Difference: amber when OnlineJobs.ph and Hubstaff differ by more than 30 minutes on a day.",
        ],
      },
    ],
    watch: [
      "Activity % = time with mouse or keyboard use ÷ tracked time. One low day is normal; look at the week before you judge.",
      "Hubstaff data updates every 5 minutes.",
      "\"Hubstaff not connected\" means the Hubstaff token is missing in Vercel. The setup steps are on the page.",
      "OnlineJobs.ph shows days in your time zone, Hubstaff in the worker's. Hours can move to the day before or after, so compare the totals.",
      "The Timeproof auto-sync runs at 08:00 through a Claude task in your Chrome (Mac on, Claude app open, signed in to OnlineJobs.ph). The badge turns amber when the last sync is older than 30 hours.",
      "\"N days not imported\" means days are missing for that month. Saving the same days again replaces them.",
    ],
    connects: [
      { label: "Workflows", href: "/workflows", why: "the team's tasks and the end-of-shift post" },
      { label: "To-do", href: "/todos", why: "what the team still has to do today" },
    ],
    shots: [
      {
        src: "/guides/team-hub-1.jpg",
        caption: "Team Hub, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 26.1 }, { n: 2, x: 1.6, y: 45.5 }, { n: 3, x: 23.6, y: 55.9 }, { n: 4, x: 8.1, y: 42.5 }, { n: 5, x: 4.5, y: 84.9 }, { n: 6, x: 82.6, y: 86 }, { n: 7, x: 92.9, y: 9.7 }],
      },
    ],
    when: "Daily",
    who: "Owner",
  },
  "/workflows": {
    what: "How the work is done: the team's tasks step by step, what to do with every kind of email, which Slack channel to use, and the jobs the dashboard runs by itself with their last result.",
    steps: [
      "Start with Team workflows: do these in order. Each task has its steps, when to do it and where to post in Slack. Click the task name to open the page you work on.",
      "Open Emails: what to do, step by step. Find the email type (\"Looks like\" helps), check its AI badge and follow the steps.",
      "Read the AI badges: Automatic (nothing to do), Draft ready (read, fix, send), AI escalates (urgent: read and send the draft), You write it (no AI) and No reply (close it).",
      "Use Slack channels to find the right channel. The Owner only channels are not for the team.",
      "Owner: check Automatic jobs. Each job shows when it runs, a status badge and the last result. Click the job name to open its page.",
      "Click the tiles Data refreshes today or Failed (30 days) to see only those runs in Data refresh history. Click again for all.",
    ],
    parts: [
      {
        title: "The goodwill ladder (\"I want my money back\")",
        steps: [
          "Check the order was delivered less than 30 days ago. We don't do exchanges: they return it and order again.",
          "Stage 1: 10% refund OR 60% store credit. They keep the item.",
          "They say no: Stage 2: 20% refund OR 80% store credit.",
          "They say no again: Stage 3: 30% refund OR 100% store credit.",
          "Still no: send the returns email for a full refund after return. More than Stage 3? Ask in Slack first.",
        ],
      },
    ],
    watch: [
      "Never use Stage 1, 2 or 3 for a broken, wrong or damaged item: they get a full refund or a new item.",
      "Chargeback or PayPal claim: don't offer money and don't argue in the email. Post the order number in #keano-backend the same day.",
      "Google, Shopify or payment warning emails: don't click anything and don't change settings. Take a screenshot and post it in Slack.",
      "No customer should wait more than 2 hours. Check the inbox at the start of the shift, then every 2 hours.",
      "Failed or Partly failed in the refresh history means some numbers are missing or old. The error is in the last column.",
      "Lumé ships with ShipGoods, which has no Slack channel: email them.",
    ],
    connects: [
      { label: "Inbox Queue", href: "/inbox-queue", why: "where the emails are answered" },
      { label: "Refunds", href: "/refunds", why: "write down every refund and its stage" },
      { label: "Disputes / Chargebacks", href: "/disputes", why: "chargebacks and their deadlines" },
      { label: "Drafting System", href: "/drafting-system", why: "the weekly \"Take bad products offline\" task" },
      { label: "To-do", href: "/todos", why: "made by the To-do list rules job" },
    ],
    shots: [
      {
        src: "/guides/workflows-1.jpg",
        caption: "Workflows, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 47.1 }, { n: 5, x: 2.4, y: 28.4 }, { n: 6, x: 28.8, y: 28.4 }],
      },
      {
        src: "/guides/workflows-2.jpg",
        caption: "Workflows, scrolled down.",
        marks: [{ n: 2, x: 4.5, y: 12.2 }, { n: 3, x: 2.4, y: 18.6 }],
      },
    ],
    when: "New team members: read it first",
    who: "Everyone",
  },
  "/store-settings": {
    what: "Settings per store that change the numbers everywhere: which orders USAdrop fulfils, the media buyer fee and its start date, and the Google Ads and TikTok Ads connections for ad spend.",
    steps: [
      "In Supplier: switch to USAdrop, type the first order USAdrop fulfils for a Google store (for example #1133), or all if every order is USAdrop. Click Save.",
      "Check the Now column: green \"USAdrop from #…\" or \"USAdrop: all orders\", grey \"ShipGoods\". Back to ShipGoods undoes the switch after you confirm.",
      "After a change, click Refresh now in the menu so today's COGS update.",
      "In Google Ads: live ad spend, click Connect Google Ads so spend comes straight from Google. Do the same in TikTok Ads with Connect TikTok Ads.",
      "In Media buyer fee, tick the store On, type the Fee % and the Starts on date, and click Save on that row.",
      "Check Saved now: grey Off, amber \"Starts …\" for a date still to come, green \"N% since …\" when it runs.",
    ],
    watch: [
      "The USAdrop switch now: Walsh & Farley from #1133, Carter & Collins from #1064, Susan & Allen from #1037 (#51037 in Shopify; the dashboard matches both), Helen Downey all orders. Lumé stays on ShipGoods.",
      "From the switch order on, COGS = USAdrop quote (product + shipping) × quantity, from the quote sheet. Products without a quote use the store average and show up as a to-do.",
      "An orange line \"The USAdrop quote sheet isn't linked yet\" means every USAdrop order is costed at the store average.",
      "The media buyer fee counts from the start date. Pick the date it really started: a date in the past also changes the profit of those past days.",
      "The fee shows on Daily Report, Home, Profit & Loss and in the break-even ROAS.",
      "The transaction fee can't be changed here: 6% of revenue for the Google stores, 2.9% for Lumé.",
      "Only the Owner can save and connect. The Google Ads and TikTok connections only read spend, clicks and impressions; they never change campaigns or budgets.",
    ],
    connects: [
      { label: "Daily Report", href: "/daily-report", why: "Fees and COGS per store use these settings" },
      { label: "Profit & Loss", href: "/profit-loss", why: "the media buyer fee comes off profit here" },
      { label: "Supplier Costs", href: "/supplier-costs", why: "COGS per supplier after the USAdrop switch" },
      { label: "COGS Invoices", href: "/cogs-invoices", why: "supplier bills checked against the quotes" },
    ],
    shots: [
      {
        src: "/guides/store-settings-1.jpg",
        caption: "Store Settings, top of the page.",
        marks: [{ n: 1, x: 4.5, y: 28.1 }, { n: 2, x: 18.0, y: 35.3 }, { n: 4, x: 4.5, y: 74 }],
      },
      {
        src: "/guides/store-settings-2.jpg",
        caption: "Store Settings, scrolled down.",
        marks: [{ n: 5, x: 4.5, y: 56.3 }, { n: 6, x: 55.4, y: 63.5 }],
      },
    ],
    when: "Only when something changes",
    who: "Owner",
  },
}
