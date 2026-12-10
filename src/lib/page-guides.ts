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
}

export const PAGE_GUIDES: Record<string, PageGuide> = {
  // ---- Home ----
  "/": {
    what: "The overview of all stores: revenue, ad spend, profit and ROAS, plus today's to-do list.",
    steps: ["Pick a date range at the top.", "Look at profit and ROAS per store.", "Work through the to-do list. Click a to-do to open the page where you fix it."],
    when: "Every morning",
    who: "Owner",
  },
  "/todos": {
    what: "Everything that needs doing today, from every page, in one list. Plus your own tasks.",
    steps: ["Start with the red (urgent) ones.", "Click Fix → to open the page where you fix it.", "Tick it off when it's done. It comes back if the problem comes back."],
    when: "Every morning, and during the day",
    who: "Owner",
  },
  "/daily-report": {
    what: "Profit for each store, day by day: revenue, ad spend, supplier cost, fees and ROAS.",
    steps: ["Pick the day or date range.", "Find days or stores with low profit or low ROAS.", "Open Product Alerts or Google Ads Scaling to act on it."],
    when: "Every morning",
    who: "Owner",
  },
  "/real-results": {
    what: "The real result of the month: income per store minus every bill, like coach Kevin's Real Result Sheet.",
    steps: [
      "Pick the month.",
      "Check the income per store. Leave a store empty to use the dashboard's Shopify number.",
      "Add every bill of the month (name + amount). It goes into the right department by itself.",
      "For ad spend, cost of goods, refunds and fees: tick \"Use dashboard\" or type the bills you paid.",
      "Look at the target model: set a goal for next month on the line that is furthest off.",
      "Press Save month.",
    ],
    when: "Once a month, in the first week of the next month",
    who: "Owner",
  },
  "/coach-report": {
    what: "The daily report posted at 09:00: all Google stores to the coach's Slack channel, and Walsh & Farley also to the OAK Media channel.",
    steps: ["Check the preview.", "Press send if you want to post it now."],
    when: "Only if the 09:00 post failed",
    who: "Owner",
  },
  "/calendar": {
    what: "What to do and when: deadlines, sale peaks, last shipping dates and work to start early.",
    steps: ["Look at this week first.", "Tick off a must-do when it's done.", "Add your own task if needed."],
    when: "Every Monday, and when planning",
    who: "Owner",
  },

  // ---- Front end ----
  "/competitors": {
    what: "Every Google dropshipping competitor we follow, with their visitors, growth, ads, Trustpilot reviews and best-sellers. Use it to spot the stores that are growing and see what they sell, so we can sell it too.",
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
      { label: "Seasons", href: "/season-board", why: "uses these stores' visits to show which clothing types are starting their season" },
      { label: "Product Importer", href: "/product-importer", why: "a product you want to sell goes to Saved, then into a batch" },
    ],
    when: "Weekly",
    who: "Owner",
  },
  "/keyword-maker": {
    what: "Find competitor stores we don't track yet. It lists the fashion keywords people search for and shows how many of our tracked competitors sell each one. When too few do, there are stores out there we haven't found yet.",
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
    when: "A few keywords every day (from the to-do)",
    who: "Owner",
  },
  "/season-board": {
    what: "What customers search for per month and country, so we list products before searches go up.",
    steps: ["Pick the country.", "Look at What to do this month.", "List the products that are missing before the searches go up."],
    when: "Every month",
    who: "Owner",
  },
  "/opportunities": {
    what: "Products our competitors sell that we don't have yet.",
    steps: ["Review the product.", "Import it as draft.", "Fix the listing with Redo Listing.", "Do the final check. Nothing goes live from this page."],
    when: "A few times a week",
    who: "Owner",
  },
  "/research": {
    what: "The product ROAS sheet: checks a product must pass before we test it.",
    steps: ["Fill in the product's numbers.", "Check each test (trends, ads, reach).", "Only test products that pass."],
    when: "Before every new product test",
    who: "Owner",
  },
  "/product-importer": {
    what: "Bring new products into a Google store with a listing that follows the Google rules.",
    steps: ["Import the products.", "Write the listing.", "Check it against the Google Merchant Center rules.", "Send it to Shopify as draft. Publish 10 a day."],
    when: "When adding products",
    who: "Owner / team",
  },
  "/listings": {
    what: "All live products in the Google stores, with listing problems and how to fix them.",
    steps: ["Pick a store.", "Open the products with a problem.", "Fix them and confirm before anything changes in Shopify."],
    when: "Weekly",
    who: "Owner / team",
  },
  "/product-performance": {
    what: "Each product's ROAS next to its break-even ROAS (no profit, no loss).",
    steps: ["Pick the date range.", "Find products below break-even.", "Use Drafting System or Product Alerts to decide what to do."],
    when: "Weekly",
    who: "Owner",
  },
  "/product-alerts": {
    what: "Products with a problem: rejected by Google, or a drafting rule that says act now.",
    steps: ["Start at the top (most urgent).", "Read why (the numbers).", "Do the fix it shows."],
    when: "Every day",
    who: "Owner",
  },
  "/product-rules": {
    what: "Every product with its status: Draft, Review, Live, Scale or Done. Same rules and answers as Product Alerts.",
    steps: ["Filter on Draft or Review.", "Check the reason.", "Act on it in Shopify or Google Ads.", "Mark it done on Product Alerts. It then shows as Done here too."],
    when: "Weekly",
    who: "Owner",
  },
  "/drafting-system": {
    what: "Which products to take offline (draft), using the Ascend rules and Adgain numbers.",
    steps: ["Go through the list from top to bottom.", "The first rule that matches decides.", "Max 50 products offline per store per day.", "Write down product, date and rule number."],
    when: "Once a week",
    who: "Owner",
  },
  "/gmc-health": {
    what: "Products Google Merchant Center rejected, and Google's price suggestions.",
    steps: ["Open the rejected products.", "Click a product to see the fix.", "Do the fix. Don't change GMC settings yourself."],
    when: "Every day",
    who: "Owner",
  },
  "/google-scaling": {
    what: "What to do today in each Google store's ad account (budget, exclusions, winners, brand search).",
    steps: ["Pick the store.", "Read today's actions.", "Make the changes in Google Ads yourself. This page changes nothing."],
    when: "Every day",
    who: "Owner",
  },
  "/price-suggestions": {
    what: "Price changes the system suggests, based on ROAS, break-even, COGS and margin.",
    steps: ["Read why each change is suggested.", "Apply the ones you agree with.", "Skip the rest."],
    when: "Twice a week",
    who: "Owner",
  },
  "/price-ladder": {
    what: "Raise a price in small steps and check sales after each step.",
    steps: ["Start a ladder for a product.", "Wait until it says ready.", "Press Next step if orders stayed about the same."],
    when: "When the to-do list says a step is ready",
    who: "Owner",
  },

  // ---- Finance ----
  "/profit-loss": {
    what: "Profit per store, per day and per month, the same as the Ascend profit sheet. All in EUR.",
    steps: ["Pick the month.", "Check profit per store.", "Compare with last month."],
    when: "Weekly and at month end",
    who: "Owner",
  },
  "/cashflow": {
    what: "How much money we have now, and what came in and went out.",
    steps: ["Check the total balance.", "Look at money in and money out.", "Type in balances that don't update by themselves."],
    when: "Weekly",
    who: "Owner",
  },
  "/supplier-costs": {
    what: "What we pay the supplier per product (COGS). Goal: 28–32% of the sale price.",
    steps: ["Look at the alerts.", "Products above 32%: ask the supplier for a lower price or raise our price.", "Send the ready-made message to the supplier."],
    when: "Weekly",
    who: "Owner",
  },
  "/cogs-invoices": {
    what: "ShipGoods invoices compared with the quote. Every charge above or below the quote is marked.",
    steps: ["Tick Only show not as quoted.", "Copy the message.", "Send it to the supplier and tick the box when it's sent."],
    when: "When the orange price banner shows",
    who: "Owner / team",
  },
  "/refund-report": {
    what: "How much we refund per store (goal: under 5% of revenue), why, and which products.",
    steps: ["Check the refund % per store.", "Look at the top reasons and products.", "Press Log it for refunds without a reason."],
    when: "Weekly",
    who: "Owner",
  },

  // ---- Customer service ----
  "/inbox-queue": {
    what: "All customer emails from every store, most urgent first. Goal: first reply within 2 hours.",
    steps: ["Start at the top.", "Approve, fix or reject the AI draft.", "P1 and chargebacks: follow the steps on Workflows."],
    when: "Start of shift, then every 2 hours",
    who: "CS",
  },
  "/refunds": {
    what: "Every refund, with exactly what went wrong. The Refund Report and Quality Checks use this list to see which products cause refunds and why, and the dashboard checks Shopify that every refund really went out.",
    steps: [
      "Find the order: store + order number + Find, then tick the refunded product(s).",
      "What exactly went wrong: pick the exact reason (goodwill is not a reason) and write the exact problem + what was agreed.",
      "How much: refund type and percentage (goodwill ladder for problems that don't get the full remedy).",
      "Paste the CommsLayer link and Log refund. Don't refund it yourself: the Owner does every refund in Shopify.",
      "Daily: Status ✓ Refunded = done; Not refunded / Partly = the Owner still has to refund it in Shopify (the red count is the Owner's to-do). Daily: fix new rows under \"Needs exact reason\" (older refunds don't need it). Full steps: the How refunds work box on this page.",
    ],
    when: "After every refund; check the red count once a day",
    who: "CS logs, the Owner refunds",
  },
  "/store-credit": {
    what: "Store credit we gave instead of a refund.",
    steps: ["Make the gift card or code in Shopify.", "Log it here."],
    when: "After every store credit",
    who: "CS",
  },
  "/cs-reports": {
    what: "What CS handled: cases per reason, store, product and team member.",
    steps: ["Pick the period.", "Look at the top reasons.", "Check how often we kept the sale."],
    when: "Weekly",
    who: "Owner / CS lead",
  },
  "/quality-checks": {
    what: "Products refunded often for quality (broken or not as described).",
    steps: ["Look at products over the limit.", "Order a test unit or ask the supplier.", "Mark it resolved or drafted."],
    when: "Weekly",
    who: "Owner / CS",
  },
  "/risky-products": {
    what: "Products with many refunds or complaints. 2 complaints in 7 days = tell the supplier.",
    steps: ["Look at the warning list.", "Tell the supplier the same day.", "Log that you told them."],
    when: "Every day",
    who: "CS",
  },
  "/price-deductions": {
    what: "Ask the supplier for a lower price when we sell more (20 and 60 units in 30 days).",
    steps: ["Look at products close to or over 20 or 60 units.", "Ask the supplier for a discount.", "Save what you asked and the agreed price."],
    when: "Weekly",
    who: "Owner / team",
  },
  "/disputes": {
    what: "Bank disputes and chargebacks with the deadline to respond.",
    steps: ["Open the one with the closest deadline.", "Chargeback: don't refund, send evidence. Inquiry: a full refund closes it.", "Submit before the deadline and mark it submitted."],
    when: "Every day",
    who: "CS manager",
  },

  // ---- Supply chain ----
  "/order-issues": {
    what: "ShipGoods orders with a problem: wrong address, stuck, or waiting for a price.",
    steps: ["Open each order.", "Fix the address or ask the supplier.", "Check again the next day."],
    when: "Every day",
    who: "Team",
  },
  "/supplier-cases": {
    what: "All supplier problems in one list: price above quote, wrong addresses, stuck orders.",
    steps: ["Start with high priority.", "Contact the supplier.", "Write down the answer."],
    when: "Every day",
    who: "Team",
  },
  "/shipments": {
    what: "Orders ShipGoods has shipped, with tracking numbers.",
    steps: ["Search the order.", "Click it for the tracking details."],
    when: "When a customer asks where their order is",
    who: "CS",
  },
  "/fulfillment-risks": {
    what: "Things that may cause shipping problems: low stock, wrong addresses, stuck orders.",
    steps: ["Look at high risk first.", "Low stock: ask the supplier or take the product offline.", "Fix addresses and stuck orders."],
    when: "Every day",
    who: "Team",
  },
  "/product-confirmations": {
    what: "Questions from ShipGoods about a product that need our reply.",
    steps: ["Add the question.", "Reply to the supplier.", "Mark it shipped."],
    when: "When ShipGoods asks something",
    who: "Team",
  },

  // ---- Team ----
  "/advisor": {
    what: "Problems the dashboard found in the numbers, with why they matter.",
    steps: ["Read the top problems.", "Open the page it links to.", "Hide the ones you handled."],
    when: "Weekly",
    who: "Owner",
  },
  "/team-hub": {
    what: "Who is working, how active they are, and the team's hours.",
    steps: ["Check who is online.", "Look at hours and activity per person."],
    when: "Daily",
    who: "Owner",
  },
  "/workflows": {
    what: "The jobs the dashboard does by itself, and the step-by-step tasks for the team.",
    steps: ["Check the automatic jobs ran OK.", "Team: follow the steps for each task and email type.", "Post in the Slack channel it says."],
    when: "New team members: read it first",
    who: "Everyone",
  },
  "/store-settings": {
    what: "Settings per store, like when the media buyer fee starts.",
    steps: ["Pick the store.", "Set the start date of the fee.", "Save. Profit pages update by themselves."],
    when: "Only when something changes",
    who: "Owner",
  },
}
