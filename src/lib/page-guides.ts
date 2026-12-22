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
      "Read Next best action at the top: the first row of your To-do list. Fix → opens the page where you fix it, Done ticks it, Why? shows the reason. \"N open\" is the same number as on To-do.",
      "Pick the period: Today, 7d, 30d (the default), 90d or 1Y. The date picker also has Yesterday, Last 14 days, This month, Last month, All time and your own dates.",
      "Pick one store in the store tabs, or leave it on Overall for all stores.",
      "Read the Net profit card first, then Revenue, Ad spend, AOV, ROAS, Refund rate, CVR and COGS. The small pill is the change against the same number of days before.",
      "In the Trend chart, switch between Net profit, Revenue and Ad spend. The dotted line is the period before.",
      "If a line says \"ROAS down …%\", click Why? to see what changed and what to do. Click ✕ to hide it for today.",
      "Under Compare stores, see which store makes or loses money.",
      "In Day by day, only numbers that need a look have a colour. It shows the last 7 days; click \"Show N more days\" for the rest.",
    ],
    parts: [
      {
        title: "The cards",
        steps: [
          "Net profit: revenue − refunds − ad spend − COGS − fees.",
          "ROAS: green at or above break-even (shown under it), orange between 1x and break-even, red below 1x.",
          "Refund rate: green up to 3%, orange up to 5%, red above 5%. The target is under 5%.",
          "CVR: orders ÷ visits by real people (bots not counted). \"—\" means Shopify visits aren't in yet.",
          "COGS: only what the supplier billed or USAdrop quoted. An order without a USAdrop price counts €0 and is listed as missing, never estimated.",
        ],
      },
      {
        title: "Lines that can show at the top",
        steps: [
          "\"Peak starting\": a clothing type is starting its season. Point at the line for the details; the full list is on Seasons.",
          "Blue box with How to fix: you came here from a to-do. Click Fix it → to pick that store for you.",
          "Orange \"Could not get today's ECB exchange rates\": backup rates are used, so amounts can be a little off.",
        ],
      },
      {
        title: "The \"ROAS down\" lines",
        steps: [
          "A line shows when a store's ROAS over the last 3 full days is 30% or more below the 7 days before, with at least €30 spend in those 3 days.",
          "Red dot: below break-even, losing money. Orange: close to break-even (less than 20% above it). Grey: dropped, but still profitable.",
          "The lines ignore the period you picked. They always look at the last 10 full days.",
        ],
      },
    ],
    watch: [
      "Today is still running. A range that includes today compares only the full days. Today's row in Day by day is faded and marked Live.",
      "The Include fees switch is on by default. Switched off, profit leaves out the transaction fee and the media buyer fee, so it looks higher than it is.",
      "COGS is never estimated. While an order has no supplier cost yet it counts €0, so profit can still go down.",
      "ROAS alone is not profit. A store can have a fine ROAS and still lose money on refunds and COGS. Check Net profit and Profit & Loss.",
      "Day by day colours ROAS by fixed steps (green 2.5x+, orange 1.5x+, red below 1.5x). Compare it with the break-even ROAS in the column next to it.",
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
        marks: [{ n: 1, x: 2.0, y: 23 }, { n: 2, x: 74.4, y: 8.6 }, { n: 3, x: 1.9, y: 36 }, { n: 4, x: 1.9, y: 44.7 }],
      },
      {
        src: "/guides/home-2.jpg",
        caption: "Home, scrolled down.",
        marks: [{ n: 5, x: 80.2, y: 5.8 }, { n: 7, x: 10.2, y: 48.3 }, { n: 8, x: 8.4, y: 84.9 }],
      },
    ],
    when: "Every morning",
    who: "Owner",
  },
  "/todos": {
    what: "Everything that needs doing today, in one list. The must-dos come from our numbers, the SOPs, the Calendar and the other pages. Your own tasks sit next to them.",
    steps: [
      "Read the blue card: how many must-dos are left and how far you are today.",
      "Click a chip in the blue card (Ads, Products, Customers…) to see only that kind. Click it again for all of them.",
      "Start in Urgent, then do Also today. Done holds everything you ticked today.",
      "The first must-do is open. Click another one to see why it is there, what to do and which rule it comes from.",
      "Click Fix → to open the page where you fix it. A row for several products or stores opens a list, and each item has its own Fix →.",
      "Tick the circle when it's done. A row for several stores ticks them all. Wrong one? Click Undo at the bottom.",
      "Under My tasks, type a task and press Enter. While you type you can add a date and a store.",
      "Tick your task when it's done, or point at it and click ✕ to delete it. You have about 6 seconds to click Undo.",
    ],
    watch: [
      "The list is made fresh every day (Amsterdam time). Most must-dos are for today only: if the problem is still there tomorrow, it comes back.",
      "The same problem in several stores is one row, with the stores behind it (for example W&F · C&C · S&A). Home and the menu count these rows too.",
      "\"Checking the other pages…\": the must-dos from refunds, disputes, suppliers, orders, stock and inbox load a little later.",
      "\"Could not check (did not load): …\" means some pages didn't answer. Those must-dos are missing, not done.",
      "A task with a later date shows \"Due …\" in blue and also appears on the Calendar. Red \"Overdue\" means its date has passed.",
      "\"Not saved\" means the tick or delete didn't go through (for example, the coach login can only view). The row comes back.",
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
        marks: [{ n: 1, x: 22.6, y: 27.4 }, { n: 2, x: 46.9, y: 25.1 }, { n: 3, x: 37.6, y: 38.1 }, { n: 4, x: 27.4, y: 44.1 }, { n: 5, x: 50.6, y: 44.1 }, { n: 6, x: 2.2, y: 59 }, { n: 7, x: 58.2, y: 43.5 }, { n: 8, x: 58.2, y: 53.9 }],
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
      "Read the tiles: Revenue, Orders, AOV, Ad spend, ROAS (with break-even) and Profit. The store table and Ad results are below them.",
      "Read each store row from left to right. Compare ROAS with BE ROAS: the small green or red line says how far above or below break-even the store is.",
      "Check the COGS colour: green means every order has its real supplier cost, orange means some orders aren't billed yet. Hover it to see how many.",
      "Scroll to Ad results for spend, clicks, impressions, CTR and CPC per store and platform (Google, Meta, TikTok).",
      "A store below break-even? Read the box \"Why each store did this\", then open Google Ads Scaling or Product Actions to fix the cause.",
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
      "Days follow each store's own time zone. In the Amsterdam morning a US store is still on yesterday; its row is faded and says \"so far\".",
      "Orders the supplier hasn't billed yet count as €0 COGS here (no estimate), so profit looks too high until they're billed. Home counts them the same way.",
      "Ranges longer than 31 days use the saved daily COGS instead of the cost per order. Ad results show at most the last 92 days.",
      "The Notes box is saved in this browser only. Someone else on another computer won't see it.",
      "\"No data\" for a day means the numbers aren't in yet. The data refreshes every hour and the open page reloads by itself.",
    ],
    connects: [
      { label: "Home", href: "/", why: "the same numbers over a period, with trends" },
      { label: "Profit & Loss", href: "/profit-loss", why: "profit over longer periods" },
      { label: "Product Actions → Numbers", href: "/product-actions?tab=numbers", why: "which products earn or burn the ad money" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "what to do with a store below break-even" },
      { label: "Store Settings", href: "/store-settings", why: "the media buyer fee start date used in Fees" },
    ],
    shots: [
      {
        src: "/guides/daily-report-1.jpg",
        caption: "Daily Report, top of the page.",
        marks: [{ n: 1, x: 78.5, y: 11.8 }, { n: 2, x: 1.8, y: 78.7 }, { n: 4, x: 2.4, y: 25.4 }],
      },
      {
        src: "/guides/daily-report-2.jpg",
        caption: "Daily Report, scrolled down.",
        marks: [{ n: 3, x: 2.4, y: 11 }, { n: 5, x: 41.7, y: 15.6 }, { n: 6, x: 69.3, y: 15.6 }, { n: 8, x: 2.4, y: 23.9 }],
      },
      {
        src: "/guides/daily-report-3.jpg",
        caption: "Daily Report, Ad results.",
        marks: [{ n: 7, x: 13.6, y: 17.1 }],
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
        marks: [{ n: 1, x: 1.8, y: 44.5 }, { n: 2, x: 20.4, y: 61.7 }, { n: 6, x: 2.4, y: 25.4 }, { n: 7, x: 63.6, y: 53 }, { n: 9, x: 89.2, y: 11.5 }],
      },
      {
        src: "/guides/real-results-2.jpg",
        caption: "Real Results, scrolled down.",
        marks: [{ n: 3, x: 3.6, y: 80.6 }, { n: 4, x: 93.6, y: 8.7 }, { n: 5, x: 83.6, y: 34.3 }],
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
        marks: [{ n: 1, x: 11.1, y: 29 }, { n: 2, x: 3.6, y: 63.7 }, { n: 3, x: 92.2, y: 15.6 }, { n: 4, x: 78.4, y: 15.6 }],
      },
    ],
    when: "Only if the 09:00 post failed",
    who: "Owner",
  },
  "/calendar": {
    what: "What to do and when: must-do deadlines, sale peaks, last shipping dates, season markers and work to start early, with the same to-do list as the To-do page.",
    steps: [
      "Know the colours: Must-do (red), Sale / peak (green), Prepare early (blue), Shipping (orange), Season (grey), Launch (light blue) and My task. \"What the colours mean\" under the month shows them.",
      "Work through Must do first. It's the same list as the To-do page, with today's calendar events and the must-do deadlines of the next 2 days.",
      "Look at the month. Today has a blue border. Each day shows 2 events; \"+N more\" means there are more.",
      "Click a day with events to see all of them with their notes. Close shuts it.",
      "Use ← Previous and Next → to change the month.",
      "Read Coming up at the bottom: every event from today on. The badge is red within 3 days and amber within 7 days.",
      "To add an event, click Add event. Fill in Date, Name and Type (Store and Note are optional) and click Add event.",
      "To delete an event you added, open its day and click Delete. Only events marked \"Added by us\" can be deleted.",
    ],
    watch: [
      "Dated tasks from My tasks show on the calendar as My task (☐ open, ✓ done). Add those under My tasks, not with Add event.",
      "Built-in dates and the season keyword tasks (\"List … season keywords\", \"Push budget on … season keywords\") come from the dashboard and can't be deleted.",
      "Season keyword tasks stay on the to-do list for their whole month until you tick them. The countries share one row.",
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
        marks: [{ n: 2, x: 8.6, y: 21.9 }, { n: 7, x: 91.3, y: 9.7 }],
      },
      {
        src: "/guides/calendar-2.jpg",
        caption: "Calendar, scrolled down.",
        marks: [{ n: 1, x: 13.2, y: 53.8 }, { n: 3, x: 70.2, y: 29.9 }, { n: 4, x: 84, y: 29.9 }, { n: 5, x: 2.4, y: 5.3 }, { n: 6, x: 10, y: 61.1 }],
      },
    ],
    when: "Every Monday, and when planning",
    who: "Owner",
  },

  // ---- Front end ----
  "/competitors": {
    what: "Step 1 of 7 in product research: who we watch. Every Google dropshipping competitor we follow, with their visitors, growth, ads, Trustpilot reviews and best-sellers. Product Ideas scans these stores every morning, so the more good stores here, the better the ideas.",
    steps: [
      "Check the TrendTrack sync line at the top. Green: most stores have last month's numbers. Orange: TrendTrack is still updating, and the page checks again by itself.",
      "To see only Scaling or Watching stores, use the Status filter. For Fast growers (30K+ visits a month, up from under 10K or doubled), set Show to Fast growers.",
      "Use the Visits filter to see only stores of one size. You can pick more than one.",
      "Search, or filter by Status, Country, Niche or CSS. Sort with Sort, or click a column header (click again to flip high → low / low → high).",
      "Read a row from left to right: visits last month and the month before, MoM % (green is growing), Ads, Products, Keywords, TP (stars · reviews) and Revenue.",
      "Click the Coverage button (for example 3/10) to open the store's best-sellers.",
      "Click Find matches in my products. Check each match, then click Check when it's right. Click the pill to switch Not covered → Partly → Covered.",
      "Scroll the table to the right and set the store's status: new, watching, scaling or dead.",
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
      "Only click Refresh from TrendTrack when you need new numbers now. It updates by itself every morning: ads and monthly visits from the free lookup. From the 10th, stores still missing the new month get TrendTrack's paid traffic data until it's in.",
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
        marks: [{ n: 1, x: 1.6, y: 50.4 }, { n: 2, x: 20.7, y: 59.3 }, { n: 3, x: 46.1, y: 59.3 }, { n: 4, x: 1.8, y: 56.2 }, { n: 5, x: 3, y: 72 }, { n: 6, x: 93, y: 70 }, { n: 9, x: 93.4, y: 57.6 }],
      },
      {
        src: "/guides/competitors-2.jpg",
        caption: "Competitors, the Coverage button clicked, table scrolled to the right.",
        marks: [{ n: 7, x: 82, y: 23.4 }, { n: 8, x: 87.8, y: 16.3 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/keyword-maker": {
    what: "Step 2 of 7 in product research: find more stores. It lists the fashion keywords people search for and shows how many of our tracked competitors sell each one. When too few do, there are stores out there we haven't found yet. Stores you add go to Competitors.",
    steps: [
      "Pick the market at the top right, for example United States or United Kingdom.",
      "Start on Research first (the default). It puts the keywords we need most on top: our competitors sell it or something like it, but fewer stores than we want. \"Today #1\" and \"Today #2\" are today's picks.",
      "Use the Show filter to change the list: Not covered yet, Rising now, We don't sell yet or Searched.",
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
          "This month: searches in this calendar month. Green means more than 15% above the average: the season is on.",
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
        marks: [{ n: 1, x: 91.8, y: 7 }, { n: 2, x: 44.3, y: 74.6 }, { n: 3, x: 28.7, y: 74.6 }, { n: 4, x: 3, y: 77.7 }, { n: 5, x: 75.5, y: 91.8 }],
      },
      {
        src: "/guides/keyword-maker-2.jpg",
        caption: "Find Competitors, scrolled down.",
        marks: [{ n: 6, x: 24.3, y: 66.7 }],
      },
    ],
    when: "A few keywords every day (from the to-do)",
    who: "Owner",
  },
  "/meta-brands": {
    what: "Branded dropship stores that run Meta ads and that we take ideas from: creatives, offers, product pages, branding. Google Shopping stores are on the Competitors page.",
    steps: [
      "Use the filters: For (which of our stores it helps) and Take from it (creatives, offer, product page, and so on).",
      "Click the number under Active ads to open the brand's ads in the Meta Ad Library. Hover it to see when it was counted.",
      "Click a note to change it. Hover it to read all of it.",
      "Change For or Status in the row itself. It saves at once.",
      "New brand? Click Add brand and fill in at least the domain.",
    ],
    when: "When you need ideas for a new ad, offer or product page.",
    connects: [{ label: "Competitors", href: "/competitors", why: "the stores on Google Shopping" }],
  },
  "/supplier-chats": {
    what: "Every order or product problem that is with a supplier. The buttons here update the supplier's Slack message for you, so you never type a format in Slack.",
    steps: [
      "Start with the tab Needs us: those wait for you. Email the customer, fill in the correct address, resend or refund.",
      "Then look at Overdue at supplier: they should have answered already.",
      "Use the buttons on a case. The supplier sees the change in the case's own Slack thread.",
      "Read the supplier's answer on the case itself. It comes in from Slack by itself.",
    ],
    when: "Every working day, after the Inbox Queue.",
    connects: [{ label: "USAdrop Issues", href: "/supplier-issues", why: "size, stock and quality questions from USAdrop" }],
  },
  "/season-board": {
    what: "Step 3 of 7 in product research: when to list. Which clothing types to add this month, how many per store, and when to spend more or less. Product Ideas uses the same season rule to put in-season products first.",
    steps: [
      "Pick the Country at the top right: US (Susan & Allen), UK (Carter & Collins), IE (Walsh & Farley) or AU (Helen Downey).",
      "Check the Peak starting box if it shows: a clothing type is starting its season at our competitors. Click a line to see what to push.",
      "Look at the year strip. NOW marks this month. Click another month to plan ahead; the whole page then shows that month.",
      "Start with What to add this month. Each row is a clothing type whose searches are going up, with how many products each store should add (+15, +20, +10 or stop). Click a row to see why.",
      "Click Plan the next upload or Product Importer in that row to add the products.",
      "Check Keywords to list now. A red Missing badge means that store has no product for the search yet: add one before the season. Copy list plan copies the list as text.",
      "Want the full list? Click Show all keywords and pick a Status, for example List now, Push budget or Phase out.",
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
      { label: "Product Actions → Numbers", href: "/product-actions?tab=numbers", why: "ROAS vs breakeven per store (the old Store budget board)" },
      { label: "Calendar", href: "/calendar", why: "the same dates; the events of the chosen month show on this page" },
    ],
    shots: [
      {
        src: "/guides/season-board-1.jpg",
        caption: "Seasons, top of the page.",
        marks: [{ n: 1, x: 67.7, y: 8.4 }, { n: 2, x: 13, y: 53.9 }, { n: 3, x: 87.8, y: 82.7 }],
      },
      {
        src: "/guides/season-board-2.jpg",
        caption: "Seasons, scrolled down.",
        marks: [{ n: 4, x: 26.6, y: 7.8 }, { n: 6, x: 24.9, y: 61.3 }, { n: 7, x: 1.8, y: 93.4 }],
      },
    ],
    when: "Every month",
    who: "Owner",
  },
  "/opportunities": {
    what: "Step 4 of 7 in product research: exactly what to list. The bestsellers of strong competitors that we don't have yet, with the season of each clothing type from Seasons. Strong = 20K+ visits last month, or 10K+ and at least doubled in a month. Plan the next upload picks the best mix for a store; you review, import as a draft, fix the listing and do a final check. Nothing goes live from this page.",
    steps: [
      "Check the line under the title: when the last scan ran and how many products it read. It scans by itself every morning at 06:30. Click Scan all competitors now only if you need it sooner.",
      "Open Plan the next upload. Pick a Store and Plan for (next 1, 3, 7 or 14 days) and click Build batch. Only top-20 bestsellers of strong competitors are picked, the fastest growing and biggest stores first. In-season clothing types get more products, off-season ones fewer (see the Season column). Before the batch shows, every picked product's page is checked at the competitor: a product no competitor sells any more is left out, set to Rejected with the reason, and the next best one takes its place. Then click Select these ... for the store. Only that batch shows below: untick any you don't want and click Approve all and open Product Importer (it approves them and opens the Product Importer with them in the box). From Seasons, the Pick ... button opens this with the store and type filled in.",
      "On To review, read each card: category, the green line with the store it is a bestseller of (its place, the store's visits last month and the month before), and the green season badge per market (for example US: List now). Click the title for the sources, what we saw and the risks.",
      "Choose the store top right on the card (Choose store…). Then click Approve, Later or Reject. Tick several cards to do this in one go in the bar.",
      "On Approved, tick the products (or use the batch) and click Send to Product Importer. It opens the Product Importer with them in the box: click Write listings there.",
      "Send to Product Importer checks each link again and sends the competitor link that is live now. If a product is gone at the competitor by the time the listing is written, the Product Importer reads the same product from another competitor that still sells it (the row says where it was gone). Only when no competitor has it any more does it show Error: reject it.",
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
      { label: "Product Actions", href: "/product-actions", why: "live products with a listing problem show there as Fix listing" },
    ],
    shots: [
      {
        src: "/guides/opportunities-1.jpg",
        caption: "Product Ideas, top of the page.",
        marks: [{ n: 1, x: 83.2, y: 11.5 }, { n: 2, x: 2.7, y: 56.2 }, { n: 3, x: 2, y: 64.9 }, { n: 5, x: 14.5, y: 61.6 }, { n: 6, x: 21.8, y: 61.6 }, { n: 8, x: 35.2, y: 61.6 }],
      },
      {
        src: "/guides/opportunities-2.jpg",
        caption: "Product Ideas, scrolled down.",
        marks: [{ n: 4, x: 87.3, y: 9.3 }],
      },
    ],
    when: "A few times a week",
    who: "Owner",
  },
  "/product-importer": {
    what: "Step 5, the last step after Product Ideas: bring new products into a Google store with a listing that follows the Google (GMC) rules. The ideas you sent from Product Ideas wait here; the AI writes the listing, you check it, it goes into Shopify as a draft and you publish (max 10 a day).",
    steps: [
      "Check Google feed changes today at the top. The target is 15% of a store's feed per day, never over 20%. \"25 left\" = room for 25 more changes, \"target met\" = only urgent ones, \"20% max reached\" = wait until tomorrow.",
      "Open New listings. Ideas you sent from Product Ideas show on the line From Product Ideas: click \"N for <store>\" to put them in the box (one store at a time). Or paste Shopify product links yourself (one per line) and pick the Store. Add notes if you know facts (for example the real fabric) and click Write listings. Keep the page open while it writes.",
      "Open the Check tab. Click a product to compare before and after: title (70 to 100 characters), description, key features, photos and the GMC check.",
      "Fix the red GMC items and set Your price. Click Save edits, or type what to change and click Rewrite.",
      "Tick the products (or Select all) and click Approve in the bar above the list. Only products that pass the GMC check and have a price are approved. Approve also puts each one in Shopify as a draft (not live), so it shows on Product Launch straight away.",
      "The draft gets the price (the competitor's price in our currency, rounded to the nearest 4.95 or 9.95; once USAdrop quotes it, 30% COGS), the competitor's size chart (in our sizes, cm) and the right collections (gender, category, New In). The line under the product says what was added. A product that couldn't get a draft (USAdrop: not in stock, no price, a Shopify error) stays on Approved with the reason: Put in Shopify as draft there tries again.",
      "Putting drafts live is on Product Launch (next in the sidebar): per store and go-live day, max 10 per store per day.",
    ],
    parts: [
      {
        title: "The other tabs",
        steps: [
          "Quick import: load a single product, many links or a whole store or collection. Set the price rule and click Import ... as draft. The Import queue holds the products approved on Product Ideas.",
          "AI listing tool: paste product details, a competitor link or an image description, pick the target store and click Write listing. Copy the title, description, key features and file names into the draft.",
          "GMC check: paste a product link (or Type it in) to see what Google would flag before you list it.",
          "The tabs Check, Approved and Rejected show how many are in each; drafts and what went live are on Product Launch (step bar).",
        ],
      },
    ],
    watch: [
      "The list follows Shopify by itself: every load, every minute while the page is open and every hour in the background. A product published in Shopify shows as live on Product Launch; archived or deleted moves to Rejected with the reason. Sync with Shopify checks right now.",
      "Nothing goes to Shopify until you approve it, and it goes in as a draft first. Quick import also only makes drafts.",
      "Every listing is written with the Google Merchant Center SEO listing prompt, word for word (title, 5 sentences, 3 key features, 20 file names).",
      "Second check: right after the listing is written, the GMC check runs and every text problem (colour or size in the title, repeated words, wrong length, sentence count, sales words) goes back to the AI to fix, up to 2 rounds. The Check tab says what it fixed. After the draft, the photo check says whether Shopify processed every photo (a failed photo becomes \"Image not processed\" in Merchant Center).",
      "No size chart when the competitor page has none you can read; sale, gift, price and home page collections are never picked. Add those by hand if needed.",
      "Publish 10 a day per store at most, and keep within the 15% feed limit.",
      "The GMC check here covers text, title, price and images. GTIN/brand, shipping and the landing page are checked by Merchant Center after the feed updates.",
      "No competitor brand names or logos in the title, text or photos.",
      "Delete only removes a product from this list. Nothing changes in Shopify.",
      "A product with Error: click Retry.",
    ],
    connects: [
      { label: "Product Ideas", href: "/opportunities", why: "approved ideas land in the Import queue here" },
      { label: "Seasons", href: "/season-board", why: "which products to add before the season" },
      { label: "Product Actions", href: "/product-actions", why: "live products with a listing problem show there as Fix listing" },
      { label: "GMC Health", href: "/gmc-health", why: "the 15% feed limit and products Google rejected" },
    ],
    shots: [
      {
        src: "/guides/product-importer-1.jpg",
        caption: "Product Importer, top of the page.",
        marks: [{ n: 1, x: 24.7, y: 29.7 }, { n: 2, x: 18.8, y: 62.4 }],
      },
      {
        src: "/guides/product-importer-2.jpg",
        caption: "Product Importer, scrolled down.",
        marks: [{ n: 3, x: 3.3, y: 7 }, { n: 5, x: 4, y: 13.5 }, { n: 6, x: 13.8, y: 3.7 }],
      },
      {
        src: "/guides/product-importer-3.jpg",
        caption: "Product Importer, one product open.",
        marks: [{ n: 4, x: 4, y: 93.7 }],
      },
    ],
    when: "When adding products",
    who: "Owner / team",
  },
  "/product-launch": {
    what: "Putting new products live in the Google stores. Per store: what can go live now, what is still on its way, the batches per go-live day, and which stores need a new batch. Writing and checking listings stays in the Product Importer.",
    steps: [
      "Full process (top): tick the stores and how many batches (1 batch = 10 NEW products per store on top of what's coming, plus what fills the last half-full day, so every store ends on a round 10/20/30; the line under it shows each store's numbers) and click Run the full process. Round up only fills each store's last half-full day (21 coming → 9 new → 30). The coloured line says where it is: Planning, Running, Done (with how many drafts it made per store) or Done, nothing made (with the reason per store). It picks the products like the planner (sales mix, each product's own season, every link checked at the competitor), writes and checks each listing and makes the Shopify drafts; products waiting for a quote go into USAdrop's sheet. Keep the page open until it says Planned (about a minute per store); the writing runs on the server. Nothing goes live: you still Put live below.",
      "Blue card: how many new listings went live today, how many are ready, and how many stores need products. The tabs under it show one store or all of them; the number is what is ready to go live.",
      "Each store has a card. The ring = new listings live today (full at 10). On the right: how many products are left, in days of 10 a day. Add a batch shows when a store has less than 2 days left.",
      "Under it, what still has to happen, in the order of the steps (hover a line for more). The button fixes it or opens the right page: write or check listings and make Shopify drafts (Product Importer), waiting for USAdrop's price (Ready for Quotation), Sort into collections, or Resync sale price.",
      "Go live today: tick the products (or Tick the top N) and click Put N live in the bar. A confirm lists the products first. Ticking one product puts only that one live. Delete N next to it deletes everything you ticked (Clear unticks all first); it asks first and archives the Shopify drafts, so you can restore them there. Deleted products also leave Ready for Quotation and USAdrop's sheet, so USAdrop doesn't quote them; one another store still waits for stays.",
      "What gets ticked by itself: the best products that are in season and priced like what sells here. Held products are at the bottom with a red label (summer item in winter, season over, or a price over 2x the highest price sold here in 30 days, before discount). They are never ticked by themselves; tick one if you want it live anyway.",
      "At the end of a row: click the photo to see it big, the arrow opens the draft in Shopify, the pencil changes the title and text, the bin deletes it (archived in Shopify). A price with dots under it can be changed: click it.",
      "Ready to go live means the Shopify draft has exactly USAdrop's quote price (read from Shopify on every load): each one shows a green USAdrop price tag (hover it for the quote, the sale price and the COGS %). A draft with any other price is in the line \"quoted: the draft needs its new sale price\": Resync sale price sets the quote price first.",
      "The labels under a product say why it is high or low in the list (Bestseller #3 = its place at the competitor, hover for the store and its visits; Not a strong bestseller = picked before that rule, delete it if you don't want it), and if USAdrop quoted it: green = good, orange = careful, red = bad (hover for the numbers). The link behind them is the competitor the product came from.",
      "Not ready yet and Put live in the last 7 days open with a click in each store's card. The batch plan for the next 7 days is at the bottom.",
    ],
    when: "Daily",
    who: "Owner",
    watch: [
      "Max 10 products live per store per day, and the Google feed limit (15% target, never over 20%) is checked per product.",
      "A product goes live only once USAdrop has quoted it; not in stock at USAdrop = it can't go live.",
    ],
    connects: [
      { label: "Product Ideas", href: "/opportunities", why: "Plan the next batch for a store" },
      { label: "Product Importer", href: "/product-importer", why: "Write and check listings, Refill dropped-out products" },
    ],
  },
  "/product-actions": {
    what: "Everything you change on a live product in the Google stores, on one page: what to draft, raise in price or fix today (To do), every product with its status (All products), and the numbers behind it (Numbers). All of it counts toward the same 15% feed limit shown at the top.",
    steps: [
      "Check the Google feed changes today bar at the top: each store may change at most 15% of its feed per day, and drafts count. \"Full\" means changes wait until tomorrow.",
      "Blue card: how many fixes are left in today's batch. The ring fills as they are applied in Shopify. Next to it: all fixes, the critical ones, what is done and how many products have numbers.",
      "To do (opens first): start with Today's batch per store. It is built from the numbers by itself, in this order: 1 Fix listing (Google rejected it), 2 urgent drafts (spending with no sales, or losing money), 3 Price Ladder steps due today, 4 other drafts, 5 price raises and lowers. Within each group the most euros per month at stake comes first, as many as each store's 15% feed room allows today. The store with the most euros at stake is first.",
      "Work each store's batch from the top. Each store is numbered 1, 2, 3… and its header shows how much of the feed that is (target 10–15% a day, never over 20%). One store at a time: tick its fixes (or Select all in that store) and click that store's Approve and apply: drafts, price changes and Price Ladder steps are made in Shopify in one go, after two checks. Prices change on every variant; the compare-at moves with the price so the % off stays the same (never over 70% off). Google rejections and listing fixes have no tick box: do those by hand, point at the row and click Mark done (on a phone: open the row first). A red cross = not applied; the reason is at the top of the store's card, with Tick N failed to try again. The rest moves into tomorrow's batch by itself.",
      "Below the batches: All fixes, ranked. It starts with the first 12; Show all opens the rest. Each product shows only its biggest fix (a product you draft doesn't also need a price raise). Click a fix to read Why (the numbers) and How to fix; hover the #rank to see why it ranks there.",
      "Keep an eye on (folded): products that need no change now, so they take no feed room.",
      "For a fix you do by hand: do it in Shopify (click the product name) or on the Prices tab, then click Mark done. A product drafted in Shopify turns Done by itself.",
      "Open Drafting rules and details per store (under the to-do list) for the Ascend rules and each product's spend, sales, ROAS and CPC over 7, 14 and 30 days.",
      "All products: every product with its status (Draft, Raise price, Review, Live, Scale, New, Done). Use the Status filter; click a row to read the rule.",
      "Prices: the price suggestions (raise, lower, or start a price ladder for a big change). Rules: Review (Google, ROAS 1.9–2.2, €30+ spend) +10% once; Google stores: a product whose own break-even ROAS is above 1.9 (Kevin's keep-live line) is raised toward 1.9 in steps of max 10%, and Google prices are never cut by cost (Kevin prices from competitors); Lumé uses TSA's USA band (break-even 1.3–1.4): raise above 1.4, lower under 1.3 with $30+ spend and ROAS 2.2 or less, never so far that ROAS falls under 1.4.",
      "USAdrop prices (our COGS from now on): on the Numbers tab, click USAdrop $ in a product's Source column and type what USAdrop charges in USD. It becomes that product's COGS for every price rule (70% rule, raises, duplicates, Price Ladder) and for the USAdrop order costs in the P&L.",
      "Batches always fit today's feed room: changes already made today (here or in Shopify) come off the 15% first, and the batch is rebuilt with what is left, so you can still do it today without going over 15%.",
      "Bestseller duplicates (coach Kevin) are in each store's batch too, as Duplicate rows: the store's top 10 sellers (5+ sold in 30 days) with a copy price at about 30% COGS. Approve and apply makes each copy as a new DRAFT product with a new title and description from the GMC SEO prompt and the same photos; the original stays live. A side and a back view are added: by Higgsfield when it has credits (about 1.5 credits a copy), otherwise by ChatGPT (OpenAI, a few cents a copy) when OPENAI_API_KEY is set in Vercel; with neither, that step is skipped. Kevin: no issue for GMC, new photos are optional. Each duplicate takes a place in the store's 15% batch, after the price changes, so they only come in when there is room left that day. Check the draft and connect it in USAdrop before publishing.",
      "Numbers: units, revenue, ad spend, ROAS against breakeven, COGS, profit and margin per product. Pick the date range at the top right; red ROAS is below breakeven.",
    ],
    watch: [
      "The three tabs use the same rules and the same answers: a product marked done in To do shows as Done in All products.",
      "Never draft more than the bar allows: the 15% limit covers drafts, price changes, title and photo changes together.",
      "Trending, seasonal and store-wide CPC exceptions are in the drafting rules; check them before drafting a product that just started.",
    ],
    connects: [
      { label: "GMC Health", href: "/gmc-health", why: "the 15% feed counter and products Google rejected" },
      { label: "Product Actions → Prices", href: "/product-actions?tab=prices", why: "where \"Raise price first\" sends you" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "exclude bad products from the campaign, not only the store" },
    ],
    when: "Daily (To do), weekly (drafting cleanup)",
    who: "Owner / team",
  },
  "/gmc-health": {
    what: "Google Merchant Center health for the Google stores: products Google disapproved, products flagged as counterfeit, Google's lower-price suggestions and the daily feed change limit. Open it to fix or draft products that can't be shown on Google Shopping.",
    steps: [
      "Check Google feed changes today at the top: the changes and drafts each store used today. The target is 15% of its products, never over 20%. \"25 left\" = room for 25 more, \"target met\" = only urgent ones, \"20% max reached\" = new changes wait until tomorrow.",
      "Pick a store with the buttons under the tabs, or keep All stores.",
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
      "Every draft and price change counts toward the 15% feed limit, also changes made in Shopify directly (for example Kopy). Extra ones wait until tomorrow.",
      "After a fix, Google checks again within a few days. The product stays on the list until it is approved.",
      "Only the owner sees the action buttons and Sync now.",
    ],
    connects: [
      { label: "Product Actions → Drafting rules", href: "/product-actions?tab=drafting", why: "the other reason to draft a Google product" },
      { label: "Product Actions → Prices", href: "/product-actions?tab=prices", why: "applied Google price changes are saved there" },
      { label: "Google Ads Scaling", href: "/google-scaling", why: "shows the disapproved count per store" },
      { label: "Product Actions", href: "/product-actions", why: "fix titles and listings of live products (Fix listing)" },
    ],
    shots: [
      {
        src: "/guides/gmc-health-1.jpg",
        caption: "GMC Health, top of the page.",
        marks: [{ n: 1, x: 24.7, y: 23.9 }, { n: 2, x: 1.8, y: 45.6 }, { n: 3, x: 2, y: 39.6 }, { n: 4, x: 85.5, y: 60.8 }, { n: 5, x: 75.3, y: 76.6 }, { n: 6, x: 94.5, y: 95.6 }, { n: 7, x: 15.3, y: 36.4 }, { n: 8, x: 24.4, y: 36.4 }, { n: 9, x: 34.1, y: 36.4 }],
      },
    ],
    when: "Every day",
    who: "Owner",
  },
  "/google-scaling": {
    what: "What to do today in each Google store's ad account, following the OAK Media × Ascend scaling SOP: tracking, test campaign, PMax, budget, exclusions, winners and brand search. The page only advises. You make every change in Google Ads yourself.",
    steps: [
      "Pick the store in the Store filter. The number after a store name is how many things to do there today.",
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
      { label: "Product Actions → Numbers", href: "/product-actions?tab=numbers", why: "ROAS per product in more detail" },
      { label: "Product Actions → Drafting rules", href: "/product-actions?tab=drafting", why: "take bad products out of the store, not only the campaign" },
      { label: "GMC Health", href: "/gmc-health", why: "fix disapproved products before you launch PMax" },
    ],
    shots: [
      {
        src: "/guides/google-scaling-1.jpg",
        caption: "Google Ads Scaling, top of the page.",
        marks: [{ n: 1, x: 1.8, y: 44.5 }, { n: 2, x: 2.4, y: 25.4 }, { n: 3, x: 15.4, y: 53 }],
      },
      {
        src: "/guides/google-scaling-2.jpg",
        caption: "Google Ads Scaling, scrolled down.",
        marks: [{ n: 4, x: 22.3, y: 7.9 }, { n: 5, x: 24.3, y: 50 }],
      },
      {
        src: "/guides/google-scaling-3.jpg",
        caption: "Google Ads Scaling, products to exclude.",
        marks: [{ n: 6, x: 86.6, y: 9.4 }, { n: 7, x: 27.7, y: 51.2 }],
      },
      {
        src: "/guides/google-scaling-4.jpg",
        caption: "Google Ads Scaling, winners and brand search.",
        marks: [{ n: 8, x: 14.6, y: 39 }, { n: 9, x: 89.2, y: 78.1 }],
      },
    ],
    when: "Every day",
    who: "Owner",
  },
  "/price-ladder": {
    what: "Raise a product's price in small steps instead of one big jump. After 7 days on a price, if orders held, the next step goes to Shopify by itself (morning run, 07:45), until the target.",
    steps: [
      "To see only Active or Completed ladders, use the Status filter; for Ready for next step, set Show.",
      "To start a ladder, click New ladder. Pick the Store and the Product, check the Current price and type the Target price. Click Create ladder and confirm twice.",
      "Read the row: Step (for example 2/5), Price now, Next price, Target, COGS% now and next, and Orders/day on this step and on the step before.",
      "Look at Orders change. Green means orders went up, orange means a small drop, red means a drop of 15% or more.",
      "Ready means 7 days have passed on this price and orders per day dropped less than 15% (or went up): the next step goes to Shopify by itself in the 07:45 run. Wait means fewer than 7 days, or a bigger drop. Click Next step to move it now instead (confirm twice).",
      "Next step changes the price in Shopify itself, on every variant. Under Next price it says what happens to the compare-at price: it moves with the price so the % off stays the same, never over 70% off.",
      "Click a row to see all steps and the progress bar. Use Pause, Resume or Cancel there.",
    ],
    watch: [
      "A ladder starts by itself when you approve a big raise (more than 10%) in Product Actions: step 1 goes to Shopify and the ladder is made. Each next step then goes to Shopify by itself after 7 days, if orders dropped less than 15%.",
      "Watch Orders/day: if a product stops selling after a step, Pause the ladder (coach Kevin: wait and see what momentum does, not too fast).",
      "Orders/day is counted over the days on this step, compared with the step before (for information).",
      "The morning run goes before anything else that day, so ladder steps take their feed room first. Automatic steps stay within the 15% target, never up to the 20% maximum.",
      "At most 4 steps between the start and the target, in the store's own currency. Steps end in .95; the last price always ends in 4.95 or 9.95.",
      "Each price step of a Google store counts toward the 15% feed limit of that day. Product Actions shows per store how many ready ladder steps go first in the morning run.",
      "Kevin: a product with 70%+ COGS skips the ladder and goes straight to 32% COGS in one change (Prices tab). Applying a new price cancels a running ladder for that product.",
    ],
    connects: [
      { label: "Product Actions → Prices", href: "/product-actions?tab=prices", why: "Start ladder there creates a ladder here" },
      { label: "To-do", href: "/todos", why: "tells you when a step is ready" },
      { label: "Product Actions → Numbers", href: "/product-actions?tab=numbers", why: "check sales and ROAS after a step" },
      { label: "GMC Health", href: "/gmc-health", why: "the daily feed change counter" },
    ],
    shots: [
      {
        src: "/guides/price-ladder-1.jpg",
        caption: "Price Ladder, top of the page.",
        marks: [{ n: 1, x: 14.2, y: 54.2 }, { n: 2, x: 84.6, y: 57.3 }, { n: 3, x: 29.7, y: 68.3 }, { n: 4, x: 84.3, y: 66 }, { n: 5, x: 2.9, y: 82.3 }, { n: 6, x: 89, y: 82.4 }, { n: 7, x: 2.4, y: 75.2 }],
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
      "Pick the period: Today, 7d, 30d, 90d or 1Y, or pick dates in the date picker. The page starts on yesterday.",
      "Read the big Profit number at the top. Green is profit, red is a loss. Under it: the change and the margin on revenue.",
      "Read Where each euro of revenue went: the bar shows how much went to COGS, Ad spend, Fees, Refunds and what stayed as Profit.",
      "Check the row of tiles: Orders, Revenue, COGS, Ad spend, Refunds, Fees and ROAS. Each % compares with the period just before (shown top right, for example \"% = vs 1 – 8 Nov\").",
      "Read the store table from left to right until Profit and Margin. Month to date shows under the Total when your period starts after the 1st.",
      "Scroll to By store: all sheet columns for every column of the profit sheet, and Day by day to find the day that went wrong.",
      "Scroll to Year overview (Sep 2026 – Aug 2027) to compare months. Profit by store shows which store did best each month.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Gross revenue: what customers paid, from Shopify. Net revenue: gross minus refunds.",
          "Refunds: on the day the refund was made. \"(€… pending)\" means Shopify still shows \"Refund pending\" (for example a Whop refund). It is counted already.",
          "Cost of goods: from the supplier costs. An orange ! means some orders have no USAdrop price yet and count $0.",
          "Media buyer fee: a % of ad spend, only from the start date set in Store Settings. Transaction fee: 6% of gross revenue for Google stores, 2.9% for LUMEGLASSES.",
          "Profit before refunds, then Profit: profit before refunds minus refunds.",
          "ROAS = gross revenue ÷ ad spend. Refunds never come off ROAS, only off profit. Profit % and COGS % are shares of gross revenue.",
        ],
      },
    ],
    watch: [
      "Revenue is not profit. A store can sell well and still lose money because its ads or refunds cost too much.",
      "An orange ! on COGS means it isn't final: some orders have no USAdrop price yet (counted $0), so the profit can still go down.",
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
        marks: [{ n: 1, x: 1.8, y: 8.4 }, { n: 2, x: 20.1, y: 5.1 }, { n: 3, x: 11.8, y: 38.7 }, { n: 4, x: 53.2, y: 38.7 }, { n: 5, x: 11.6, y: 65.4 }, { n: 6, x: 4.8, y: 82.1 }],
      },
      {
        src: "/guides/profit-loss-2.jpg",
        caption: "Profit & Loss, scrolled down.",
        marks: [{ n: 7, x: 23, y: 9.1 }, { n: 8, x: 29.2, y: 56.5 }],
      },
    ],
    when: "Weekly and at month end",
    who: "Owner",
  },
  "/cashflow": {
    what: "How much cash we have right now, where it sits (bank, Shopify Payments, Whop, PayPal), and what came in and went out per day. All in EUR. Open it before a big spend, so you know what you can really use.",
    steps: [
      "Read the top line: Liquid funds + Non-liquid funds − Open invoices = Total balance. \"missing: …\" under Total balance lists balances that are not in it yet.",
      "Liquid funds: bank and ad accounts (typed in), Shopify Payments balance and Whop withdrawable (live).",
      "Non-liquid funds: PayPal (live, or the balance you typed: click the amount), Whop pending + reserve.",
      "Open invoices: USAdrop orders not paid yet (live) plus bills you type in, this week or delayed.",
      "Click \"Details: money in/out per day, per store, per processor, Whop payouts\" for the rest:",
      "Check Shopify Payments per store: Pending, On the way to bank, Paid out (30 days), Fees (30 days) and Last payout.",
      "Under Bank accounts, type the name and the amount in EUR and click Add. Click an amount to update it.",
      "Whale Checkout or Other without a live link: click \"No live link: type in the balance\" and type it in. PayPal without a live link: type it on its line under Non-liquid funds.",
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
      "PayPal is never estimated: without a live link it shows \"type in\" until you type today's balance.",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 10.8, y: 34.3 }, { n: 3, x: 24.6, y: 34.3 }, { n: 4, x: 72.4, y: 51.8 }, { n: 7, x: 3.6, y: 65.4 }],
      },
      {
        src: "/guides/cashflow-2.jpg",
        caption: "Cashflow & Balance, scrolled down.",
        marks: [{ n: 5, x: 1.8, y: 6.5 }, { n: 6, x: 23.4, y: 16 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/supplier-costs": {
    what: "What we pay the supplier per product (COGS) against the sale price. Google stores use the USAdrop price, Lumé the ShipGoods average. Goal: COGS is 28–32% of the sale price. Open it to see which products cost too much and whether they are being fixed.",
    steps: [
      "Read the tiles: Products, Avg COGS per unit (USD), COGS% on target, COGS% alerts and Break-even ROAS (avg). To see only COGS% on target, set Show in the filter row; the Alerts filter shows the other groups.",
      "Read the box \"… products with COGS above 32%\": one line per product with its COGS%, its store and what happens to it. Hover a line for the variants and prices. Nothing to do by hand: Product Actions raises each price to 28–32% COGS in steps (Kevin), and USAdrop is asked for a lower price in the daily PRICES list. Prices with COGS under 28% are lowered there too.",
      "The end of a line says where the fix is: \"Ladder: now …, next …\" or the old → the new price (\"ready now\" or the day). Click it to open that page. \"No raise at today's price\" or \"no USAdrop price\" means nothing is lined up yet.",
      "Handled a product yourself? Tick its line. It is also ticked on the To-do list.",
      "Click Show at the end of a line to see that store's products with a COGS% alert in the table.",
      "The box \"… products need action\" counts them. To see only those (above 32% / below 28%, prices not matching the quote, volume discount), use the Alerts filter below.",
      "Filter with Store and Alerts, and Sort by Quantity, Total COGS, COGS% or Cost changes most.",
      "Click a row to see its orders, total COGS, lowest and highest cost, quoted price, last order and the next step.",
    ],
    parts: [
      {
        title: "The columns",
        steps: [
          "Units (30 days): units in the last 30 days, ShipGoods and USAdrop orders together. Each order counts once.",
          "Sale price: in the store's own currency (\"live\" = today's price in the store). COGS (USD): the USAdrop price for Google stores, the ShipGoods average for Lumé.",
          "COGS%: green at 28–32%, orange just outside (25–28% or 32–35%), red further out.",
          "BE ROAS: the ROAS where the product makes no profit. Your ROAS must be higher.",
          "Status: OK, High (above 32%) or Low (below 28%). Action: COGS, Price (above the quote) or Discount (volume).",
        ],
      },
    ],
    watch: [
      "Orange % = being fixed: on a Price Ladder, or a raise is lined up in Product Actions. Red % = nothing lined up yet, so start there.",
      "Below 28% is not good news by itself: the price may be too high to sell. Product Actions lowers it to 28–32%.",
      "Costs are in USD. Sale prices are in the store's currency and converted before COGS% is worked out.",
      "The table lists what sold in the last 30 days: ShipGoods orders plus the USAdrop orders of W&F (from #1133), C&C (#1064), S&A (#51037) and Helen Downey (all). A product without a sale is not here; Product Actions checks every live Google product.",
      "A Google product without a USAdrop price shows \"no USAdrop price\" and gets no COGS% (we never guess). Ask USAdrop for a quote.",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 27.1, y: 49.6 }, { n: 3, x: 85.2, y: 63 }, { n: 4, x: 3.6, y: 70.5 }, { n: 5, x: 97.2, y: 70.5 }],
      },
      {
        src: "/guides/supplier-costs-2.jpg",
        caption: "Supplier Costs, scrolled down.",
        marks: [{ n: 6, x: 21.5, y: 9.2 }, { n: 7, x: 1.8, y: 31.2 }, { n: 8, x: 2.4, y: 45.3 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/cogs-invoices": {
    what: "Every supplier bill per order, checked against the quote. USAdrop (the Google stores now): upload USAdrop's invoice Excel every day; every line is read in, becomes that order's COGS and is compared with the product's USAdrop quote. ShipGoods (Lumé, and Google store orders from before USAdrop) is folded away below.",
    steps: [
      "Drop today's USAdrop invoice (.xlsx) in the USAdrop invoices box. Every line is read; orders already on an earlier invoice are skipped, so nothing counts twice. Check what it found, then click Save.",
      "Read the tiles: Invoices (30 days), Total charged (30 days) and Charged above quote count USAdrop and ShipGoods together (the sub line splits them). ShipGoods balance is the money left at ShipGoods.",
      "In USAdrop invoices: billed vs quote, each order shows Billed, Quote and a Check pill. Click an order to see every item: billed price per unit next to the USAdrop quote.",
      "In the filter row at the top, set Show to Not as quoted (above or below) or Charged above quote.",
      "No USAdrop quote yet: the first billed price becomes the product's quote (the first price is locked), so the next invoice is checked against it.",
      "Paste USAdrop's order list (quotes, not paid yet) under the upload box: those orders use USAdrop's quote as COGS until their invoice is in.",
      "Open ShipGoods invoices for Lumé and older Google store orders: same checks against the ShipGoods quotation sheet or launch sheet.",
    ],
    parts: [
      {
        title: "ShipGoods table columns",
        steps: [
          "Product total and Discount: the order's product cost and any discount ShipGoods gave.",
          "Charged: what ShipGoods charged for the items that have a quote. \"of $… invoice\" shows the full invoice when it is different.",
          "Quoted: our quote × quantity, for the items with a quote.",
          "Difference: charged minus quoted. Plus (+) means we paid more than the quote. Red above $0.50.",
          "No ShipGoods quote: an older order whose product had no ShipGoods quote; the P&L uses what ShipGoods billed.",
        ],
      },
    ],
    watch: [
      "The quote should always be right. Above quote: ask for the difference back. Below quote: ask which one is right, the quote or the bill.",
      "An item counts as above or below the quote only when it differs by more than $0.50 and more than 3% per unit.",
      "Orders charged above the quote are posted in Slack by themselves (#supplier-payments, each order once). Orders charged below the quote are never posted.",
      "USAdrop amounts are real invoice numbers, never estimates. An item without a USAdrop quote or bill counts $0 and is listed as missing.",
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
        marks: [{ n: 1, x: 17.9, y: 53 }, { n: 2, x: 2.4, y: 25.4 }, { n: 4, x: 15.9, y: 41.4 }, { n: 6, x: 4.6, y: 81.4 }],
      },
      {
        src: "/guides/cogs-invoices-2.jpg",
        caption: "COGS Invoices, scrolled down.",
        marks: [{ n: 3, x: 26.6, y: 9.2 }, { n: 5, x: 86.6, y: 45.2 }, { n: 7, x: 3.6, y: 95.8 }],
      },
    ],
    when: "When the orange price banner shows",
    who: "Owner / team",
  },
  "/refund-report": {
    what: "How much money went back to customers per store, as a share of revenue (goal: under 5%). Also why they got it and which products cause it. Amounts come from Shopify, reasons from the CS refund log.",
    steps: [
      "Pick the Period in the filter row: 7 days, 30 days or 90 days.",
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
        marks: [{ n: 1, x: 1.8, y: 31.4 }, { n: 2, x: 2.4, y: 10.1 }, { n: 3, x: 19.9, y: 39.9 }, { n: 4, x: 24.3, y: 85.6 }, { n: 5, x: 69.8, y: 85.6 }],
      },
      {
        src: "/guides/refund-report-2.jpg",
        caption: "Refund Report, scrolled down.",
        marks: [{ n: 6, x: 92.9, y: 53.5 }],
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
      "To see only Open, Too late (SLA) or P1 open tickets, use Show in the filter row; Waiting on us is in the State filter.",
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
        caption: "Inbox Queue, top of the page.",
        marks: [{ n: 1, x: 25.6, y: 49.1 }, { n: 2, x: 35.1, y: 49.1 }, { n: 3, x: 1.8, y: 52.3 }, { n: 4, x: 2.4, y: 64.7 }, { n: 5, x: 42.7, y: 71.1 }, { n: 8, x: 91, y: 11.5 }],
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
      "Owner, every day: click \"Still to refund\" above the list. Refund each one in Shopify. The dashboard sees it and turns it green.",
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
        caption: "Refunds, the form.",
        marks: [{ n: 2, x: 3, y: 5.4 }, { n: 4, x: 3, y: 27.3 }, { n: 5, x: 3, y: 61.9 }, { n: 6, x: 3.6, y: 96.9 }],
      },
      {
        src: "/guides/refunds-2.jpg",
        caption: "Refunds, the list.",
        marks: [{ n: 7, x: 40.3, y: 6.5 }, { n: 8, x: 50.5, y: 6.5 }],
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
          "Logged (last 30 days), with the total value under it: to see only those credits, set Period to Last 30 days.",
          "Not used yet: credits the customer still has, with their value. To see only those, use the Status filter.",
          "Used: credits the customer spent (Status filter: Used).",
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
        marks: [{ n: 2, x: 3.6, y: 44.5 }, { n: 3, x: 3.6, y: 55.9 }, { n: 4, x: 35.7, y: 56 }, { n: 5, x: 73.2, y: 56 }, { n: 6, x: 3.6, y: 75.4 }, { n: 7, x: 76.6, y: 96.6 }],
      },
    ],
    when: "After every store credit",
    who: "CS",
  },
  "/cs-reports": {
    what: "What CS handled, built from the Refunds and Store Credit logs. One case is one refund or one store credit. Use it to see the reasons, the stores, the product types and the team members behind the cases, and how often we kept the sale.",
    steps: [
      "Pick the Period (7, 30 or 90 days) and, if you want, one or more stores in the filter row.",
      "Read the tiles: Cases, Kept the sale, Most common reason and Store credit used.",
      "A line about refunds with no reason? Those refunds were made in Shopify but never logged. Log them on the Refund Report with \"Log it\".",
      "The Cases per week chart is further down. Green = sale kept, red = full refund, grey = no reason logged yet.",
      "Scroll to the tables By reason and By store to see what is behind the numbers.",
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
        marks: [{ n: 1, x: 15.4, y: 41.4 }, { n: 2, x: 2.4, y: 25.4 }, { n: 3, x: 65, y: 51.1 }, { n: 4, x: 16.9, y: 61.2 }],
      },
      {
        src: "/guides/cs-reports-2.jpg",
        caption: "Reports, scrolled down.",
        marks: [{ n: 5, x: 13.6, y: 9.1 }, { n: 6, x: 17, y: 79.6 }],
      },
    ],
    when: "Weekly",
    who: "Owner / CS lead",
  },
  "/quality-checks": {
    what: "Two quality checks in one page. 1. Every product that reaches 5 sales gets a supplier quality check in Slack. 2. Products refunded often for quality, against units sold in the last 90 days.",
    steps: [
      "Read the tiles: QC in Slack, QC done, Flagged by complaints and Complaints: waiting on supplier. Needs QC (5+ sales) is the first tab of the QC list. For flagged or waiting complaints, use Show in the filter row.",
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
      { label: "Product Actions → All products", href: "/product-actions?tab=products", why: "draft a product that stays bad" },
    ],
    shots: [
      {
        src: "/guides/quality-checks-1.jpg",
        caption: "Quality Checks, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 11.1 }, { n: 2, x: 3.3, y: 41.8 }, { n: 3, x: 78.4, y: 54 }, { n: 4, x: 42.8, y: 47.9 }, { n: 6, x: 16.8, y: 72.6 }, { n: 7, x: 2.4, y: 88.1 }],
      },
    ],
    when: "Weekly",
    who: "Owner / CS",
  },
  "/risky-products": {
    what: "The early warning for bad products. It lists products with 2 or more complaints in the last 7 days, and every product refunded too often. Tell the supplier the same day, before the product causes more refunds.",
    steps: [
      "Read the tiles: Many complaints now, Supplier told, Cleared (last 30 days) and the Warning limit (2+ in 7 days).",
      "To see only Many complaints now or Supplier told, use Show in the filter row. Filter by Store if you want.",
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
      { label: "Product Actions → Drafting rules", href: "/product-actions?tab=drafting", why: "take a product that stays bad offline" },
    ],
    shots: [
      {
        src: "/guides/risky-products-1.jpg",
        caption: "Risky Products, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 16, y: 41.4 }, { n: 3, x: 26.1, y: 53 }],
      },
      {
        src: "/guides/risky-products-2.jpg",
        caption: "Risky Products, scrolled down.",
        marks: [{ n: 4, x: 60, y: 88 }, { n: 5, x: 75.9, y: 91.5 }, { n: 6, x: 87, y: 91.5 }, { n: 7, x: 94.3, y: 91.5 }],
      },
    ],
    when: "Every day",
    who: "CS",
  },
  "/price-deductions": {
    what: "Ask the supplier for a lower cost price when a product sells more. At 20 units in 30 days ask for a volume discount (tier 1), at 60 for a bigger one (tier 2). It keeps what you asked, the agreed price and the saving.",
    steps: [
      "Read the tiles: Products (5+ units in 30 days), At tier 1 (20), At tier 2 (60), Close to next tier and Saving agreed. Use the Tier filter for tier 1 or 2, and Show for Close to next tier.",
      "Filter by Store or by Tier: Tier 2, Tier 1, Close to tier 1 or Not close yet.",
      "Read the Progress bar and pill: \"… to tier 1\", \"Tier 1 · … to tier 2\" or \"Tier 2\". A red Ask supplier status means it reached a tier and nobody asked yet.",
      "Click a row. If it is not in Slack yet, click Send to Slack now (it also goes by itself every 2 hours, 5 at a time).",
      "When a product moves up a tier, click Ask for the tier 2 price in Slack.",
      "Follow the thread: \"Slack · waiting\" or \"Slack · 1 reply\". Click it to open the thread.",
      "When the supplier answers, type the Agreed unit price (USD) and a note, then click Agreed. Or click Asked supplier or Declined.",
    ],
    watch: [
      "A supplier reply in the format \"Old price | New price | Valid from\" (e.g. 18.40 | 16.90 | 15 Dec) sets the status to Agreed by itself. Other replies show as \"Last reply\".",
      "No reply after 48 hours: a reminder goes into the thread.",
      "Prices here are cost prices in USD, not selling prices.",
      "Saving = (average cost − agreed price) × units in the last 30 days. It changes when sales change.",
      "Units come from ShipGoods plus the USAdrop orders of W&F (from #1133), C&C (#1064), S&A (#51037) and Helen Downey (all). Units without a USAdrop price count $0 and are marked \"without a price\". Blinky (stopped 26 Nov) is left out.",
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
        marks: [{ n: 1, x: 2.4, y: 11.1 }, { n: 2, x: 1.8, y: 32.4 }, { n: 3, x: 36.7, y: 38.6 }, { n: 4, x: 2.4, y: 51.9 }, { n: 6, x: 84.3, y: 87.8 }, { n: 7, x: 84.4, y: 59 }],
      },
    ],
    when: "Weekly",
    who: "Owner / team",
  },
  "/disputes": {
    what: "Bank disputes and chargebacks from Shopify Payments for every store, with the deadline to respond. Miss the deadline and the case is lost.",
    steps: [
      "Read the tiles: Action needed, Waiting, Won (90 days) and Lost (90 days). Set State to Action needed to see only the cases we must answer.",
      "Work by Deadline, nearest first. A red deadline means 3 days or less.",
      "Check the Type: Inquiry (blue) or Chargeback (red), then the Reason and the Amount.",
      "Click a row. Choose Fight (submit evidence), Accept, or for an inquiry Full refund (inquiry).",
      "For a chargeback, click Build evidence pack. Read it, click Write response with Claude, fill in every [CS: …] line, then click Save to Shopify (does not submit).",
      "Open the order in Shopify, upload the files from the list, check the text and click Submit response there.",
      "Back here, tick the evidence you sent, add a note and click Evidence sent.",
      "Check Dispute rate per store at the top: disputes ÷ orders in the last 90 days. Right under it, Whop reserve risk shows the same for the Whop accounts.",
    ],
    watch: [
      "Whop reserve risk (second panel, Whop stores): since 1 Dec 2026 Whop's risk engine sets the reserve every 6 hours from chargebacks, dispute alerts and fraud warnings vs orders. Dispute alerts count toward the reserve even though they are not in the dispute rate. Keep the 90-day dispute rate under 0.7%, refund before a complaint turns into a dispute, and upload tracking on every order (coach Kevin: be extra sharp on the Whop dispute rate now).",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 8, x: 20.2, y: 47.5 }],
      },
      {
        src: "/guides/disputes-2.jpg",
        caption: "Disputes / Chargebacks, scrolled down.",
        marks: [{ n: 2, x: 54, y: 17.4 }, { n: 3, x: 14.5, y: 17.4 }, { n: 4, x: 2.4, y: 30.7 }],
      },
    ],
    when: "Every day",
    who: "CS manager",
  },

  // ---- Supply chain ----
  "/order-issues": {
    what: "ShipGoods orders from the last 30 days that have a problem: a wrong address or stuck in processing. Fix them before the customer asks where the order is.",
    steps: [
      "Looking for a Google store order? USAdrop ships those now, so their newer orders are not on this page. Look on Supplier Chats.",
      "Read the tiles: Open issues, Address errors, Stuck (over 48h) and Waiting for quote.",
      "Address errors: use the Status filter. Stuck (over 48h) or Waiting for quote: use Show. Set Show to All to see everything.",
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
        marks: [{ n: 2, x: 2.4, y: 11.1 }, { n: 3, x: 21.6, y: 23.6 }, { n: 4, x: 1.8, y: 26.8 }, { n: 5, x: 48.9, y: 38.2 }, { n: 6, x: 51, y: 49.3 }, { n: 7, x: 16.4, y: 86.7 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/supplier-cases": {
    what: "All supplier problems in one list, grouped per store: products charged above the quote, wrong addresses and stuck orders. Built from ShipGoods orders and invoices, and USAdrop orders for COGS%. Use it to know what to ask the supplier today.",
    steps: [
      "Read the tiles: Open cases, High priority, Medium priority and Overcharged products.",
      "Set Priority to High first. Set it to All to see everything.",
      "Filter by Store or Type if you want.",
      "Read each case: the Problem, how many orders it affects and What to do.",
      "Address: fix the address in the ShipGoods dashboard. Stuck: contact ShipGoods support.",
      "Overcharged: the product list is further down the page. Ask the supplier for the quoted price, or update the quote if the new price is right.",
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
      "This page only has ShipGoods data. Google store orders shipped by USAdrop are not here.",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 22, y: 37.9 }, { n: 3, x: 1.8, y: 41.1 }, { n: 4, x: 27.6, y: 47.3 }, { n: 5, x: 72, y: 47.3 }, { n: 7, x: 91, y: 11.5 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/shipments": {
    what: "Orders ShipGoods has shipped in the last 30 days, with their tracking numbers. Open it when a customer asks where their order is.",
    steps: [
      "First check who shipped it: Google store orders shipped by USAdrop are not on this page. Find that tracking number in the Shopify order.",
      "Pick the Store with the Store filter. Pick a Carrier if you want.",
      "Find the order number in the list. It is sorted with the newest update first.",
      "Click the tracking number to open the carrier's tracking page. Send that link to the customer.",
      "Click a row to see when the order was created and any extra tracking numbers (an order can ship in more than one parcel).",
      "The carrier table further down shows how many shipments each carrier has.",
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
        caption: "Shipments, top of the page.",
        marks: [{ n: 2, x: 1.8, y: 41.1 }, { n: 3, x: 37.7, y: 47.3 }, { n: 4, x: 48.5, y: 52.3 }, { n: 5, x: 2.4, y: 63.1 }, { n: 6, x: 12.5, y: 88.6 }],
      },
    ],
    when: "When a customer asks where their order is",
    who: "CS",
  },
  "/fulfillment-risks": {
    what: "Things that may cause shipping problems: products with low or no stock at ShipGoods, products not updated for a long time, and stores with many order issues. Use it to act before orders get stuck.",
    steps: [
      "Read the tiles: High risk products, Medium risk products, Issue rate (last 30 days), ShipGoods balance, and the orders: Address errors, Waiting to be processed, Waiting for quote and Active stores.",
      "To see only high or medium risk products, use the Risk filter above the list.",
      "For each high risk product: ask the supplier for stock, or take the product offline in the store.",
      "Scroll to \"Shipping health per store\". Click a red Issues number to see the orders behind it.",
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
      "This page only has ShipGoods data. Google store orders shipped by USAdrop are not here.",
      "\"Stuck orders\" on this page counts every order waiting to be processed, also new ones. On Order Issues, stuck means waiting over 48 hours.",
      "The product list is ShipGoods' whole catalogue, not one store. It shows at most 50 products.",
      "\"Active stores ... of 5\" is a fixed number, not the real count of stores we have.",
      "Price per unit and the balance are in USD.",
    ],
    connects: [
      { label: "Order Issues", href: "/order-issues", why: "fix the address and stuck orders" },
      { label: "Supplier Cases", href: "/supplier-cases", why: "the same problems with what to do" },
    ],
    shots: [
      {
        src: "/guides/fulfillment-risks-1.jpg",
        caption: "Fulfillment Risks, top of the page.",
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 4, x: 48.1, y: 82.5 }, { n: 6, x: 74.7, y: 25.4 }],
      },
      {
        src: "/guides/fulfillment-risks-2.jpg",
        caption: "Fulfillment Risks, scrolled down.",
        marks: [{ n: 2, x: 1.8, y: 39.4 }, { n: 3, x: 5.3, y: 54 }],
      },
    ],
    when: "Every day",
    who: "Team",
  },
  "/supplier-issues": {
    what: "Where USAdrop and Keano sort out product problems on orders (colour difference, other style, size): one row per problem, with the photos, the alternative USAdrop suggests, a chat and Keano's decision. It replaces the shared Google Sheet.",
    steps: [
      "USAdrop: click + New issue (top right) for every product problem.",
      "Pick the store, then search the product (the list comes from the live store) and fill in the variant, e.g. Grey / L.",
      "Fill in the order number(s) (e.g. #1234, #1235), pick the problem and write in one sentence what is wrong.",
      "Add photos. Problem photos = what came from the factory. Alternative photos (plus the 1688 link) = what you suggest instead. Click +, paste (Cmd+V) or drag photos in.",
      "Click Add issue. It shows in the table as Waiting on Keano.",
      "The tiles show where every issue is: Waiting on Keano (Keano must decide or answer), Waiting on USAdrop (USAdrop must act), Waiting on the customer (out of stock), Resolved. To see only one, use Show in the filter row.",
      "Click a row to open it: the photos big, the alternative and the messages. Orange status = waits on Keano.",
      "Messages: ask or answer in the box. Enter sends, Shift+Enter is a new line.",
      "Keano clicks Approve alternative or Reject (with a short reason). Both move the issue to Waiting on USAdrop. After a Reject, USAdrop sees a red note with the reason; the rejected option moves to Earlier options (rejected), so the Alternative box is empty. USAdrop adds new alternative photos or a new 1688 link (or replies), then clicks Send new option to Keano. The issue comes back to Keano to decide again.",
      "USAdrop does what was decided and ticks Handled (USAdrop column). After an approval the issue closes by itself and moves to Resolved.",
    ],
    watch: [
      "Only Keano approves, rejects and closes an issue. USAdrop adds issues, photos, links and messages, and ticks Handled.",
      "One issue per product and problem. The same problem on several orders goes in one issue (order numbers with a comma between them).",
      "Photos are private: only logged-in users can see them.",
      "Nothing on this page changes the Shopify order or refunds the customer: Keano handles the customer separately.",
    ],
    shots: [
      {
        src: "/guides/supplier-issues-1.jpg",
        caption: "USAdrop Issues, top of the page.",
        marks: [{ n: 1, x: 89.1, y: 11.5 }, { n: 6, x: 2.4, y: 25.4 }],
      },
      {
        src: "/guides/supplier-issues-2.jpg",
        caption: "USAdrop Issues, the form.",
        marks: [{ n: 2, x: 3.6, y: 21.3 }, { n: 3, x: 49.7, y: 29 }, { n: 4, x: 13.5, y: 59.6 }, { n: 5, x: 3.6, y: 82.1 }],
      },
      {
        src: "/guides/supplier-issues-3.jpg",
        caption: "USAdrop Issues, one issue open.",
        marks: [{ n: 7, x: 2.4, y: 18.5 }, { n: 8, x: 50, y: 64.1 }, { n: 9, x: 55.7, y: 74.5 }, { n: 10, x: 81.4, y: 7.8 }],
      },
    ],
    when: "Every day",
    who: "Keano + USAdrop",
  },

  // ---- Team ----
  "/advisor": {
    what: "The dashboard checks its own data, refreshes and setup. Each card is something missing or broken right now, with what to do and why it matters.",
    steps: [
      "Read the tiles: High, Medium and Low priority.",
      "To see only one, use the Priority filter above the cards. The count on the right shows how many problems are listed.",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 1.8, y: 41.1 }, { n: 3, x: 3.2, y: 49.4 }, { n: 4, x: 3.9, y: 60.7 }, { n: 5, x: 91.3, y: 49.8 }],
      },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/team-hub": {
    what: "Who is working, how many hours, how active they are and their tasks, from Hubstaff. Plus the OnlineJobs.ph Timeproof hours next to Hubstaff, to check the hours we pay for.",
    steps: [
      "Read the tiles: Online now, Hours today, Hours this week and To pay. To see only the people online, use the Status filter.",
      "Every Saturday: pay the hours in To pay. That is the finished week, Saturday to Friday. The hours of that Saturday itself count for the next week.",
      "In Members, filter by Role or Status (online or offline).",
      "Read a row: Status, Role, Today (hours), Activity %, This week, To pay, Tasks and Last active.",
      "Open Tasks to see the open Hubstaff tasks with project, who it's assigned to, status and due date. The projects are listed below them.",
      "Scroll to OnlineJobs.ph Timeproof. Pick the month (and the worker), and compare the OnlineJobs.ph hours per day with Hubstaff. Every pay week has its own total.",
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
        marks: [{ n: 1, x: 2.4, y: 25.4 }, { n: 2, x: 74.7, y: 25.4 }, { n: 3, x: 1.8, y: 51 }, { n: 4, x: 2.4, y: 63.4 }, { n: 5, x: 12.4, y: 41.7 }, { n: 8, x: 91, y: 11.5 }],
      },
      {
        src: "/guides/team-hub-2.jpg",
        caption: "Team Hub, scrolled down.",
        marks: [{ n: 6, x: 22.2, y: 9.2 }, { n: 7, x: 83.3, y: 7.3 }],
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
      "To see only today's or failed runs in Data refresh history, use Show above it.",
    ],
    parts: [
      {
        title: "The goodwill ladder (\"I want my money back\")",
        steps: [
          "Check the order was delivered less than 30 days ago. We don't do exchanges: they return it and order again.",
          "Stage 1: 10% refund OR 60% store credit. They keep the item.",
          "They say no: Stage 2: 20% refund OR 80% store credit.",
          "They say no again: Stage 3: 30% refund OR 100% store credit.",
          "Still no: send the returns email for a full refund after return. More than Stage 3? Ask Keano first.",
        ],
      },
    ],
    watch: [
      "Never use Stage 1, 2 or 3 for a broken, wrong or damaged item: they get a full refund or a new item.",
      "Chargeback or PayPal claim: don't offer money and don't argue in the email. Send Keano the order number the same day.",
      "Google, Shopify or payment warning emails: don't click anything and don't change settings. Take a screenshot and send it to Keano.",
      "No customer should wait more than 2 hours. Check the inbox at the start of the shift, then every 2 hours.",
      "Failed or Partly failed in the refresh history means some numbers are missing or old. The error is in the last column.",
      "Lumé ships with ShipGoods, which has no Slack channel: email them.",
    ],
    connects: [
      { label: "Inbox Queue", href: "/inbox-queue", why: "where the emails are answered" },
      { label: "Refunds", href: "/refunds", why: "write down every refund and its stage" },
      { label: "Disputes / Chargebacks", href: "/disputes", why: "chargebacks and their deadlines" },
      { label: "Product Actions → Drafting rules", href: "/product-actions?tab=drafting", why: "the weekly \"Take bad products offline\" task" },
      { label: "To-do", href: "/todos", why: "made by the To-do list rules job" },
    ],
    shots: [
      {
        src: "/guides/workflows-1.jpg",
        caption: "Workflows, top of the page.",
        marks: [{ n: 1, x: 35.1, y: 47.5 }],
      },
      {
        src: "/guides/workflows-2.jpg",
        caption: "Workflows, scrolled down.",
        marks: [{ n: 2, x: 25.7, y: 9.2 }, { n: 3, x: 21, y: 21.8 }],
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
      "From the switch order on, COGS = USAdrop invoice, or USAdrop price (product + shipping) × quantity. Products without a USAdrop price count $0 and show up as a to-do.",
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
        marks: [{ n: 1, x: 50.9, y: 40.2 }, { n: 2, x: 18.5, y: 34.6 }, { n: 4, x: 3.6, y: 91.2 }],
      },
      {
        src: "/guides/store-settings-2.jpg",
        caption: "Store Settings, scrolled down.",
        marks: [{ n: 5, x: 17, y: 45.5 }, { n: 6, x: 56.1, y: 54.2 }],
      },
    ],
    when: "Only when something changes",
    who: "Owner",
  },
}
