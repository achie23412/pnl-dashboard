// The short "what is this page" box at the top of every page: what it's for, what to do, and when.
// Keyed by the page's path. Keep each line short and in simple words.
export type PageGuide = {
  what: string // one sentence: what the page shows
  steps: string[] // what you do here, in order
  when: string // how often / when to open it
  who?: string // who uses it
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
    what: "Every competitor store we follow, with visits, Trustpilot reviews, markets and best-sellers.",
    steps: ["Sort by visits or reviews.", "Click a store to see its best-sellers.", "Use Find matches to see which of their products we also sell."],
    when: "Weekly",
    who: "Owner",
  },
  "/keyword-maker": {
    what: "Find new competitor stores through keywords that few tracked stores sell.",
    steps: ["Pick a keyword with many searches and few tracked stores.", "Search it on Google Shopping.", "Paste the stores you find, check them and add them to the tracker."],
    when: "When you look for new competitors",
    who: "Owner",
  },
  "/keywords": {
    what: "6,938 fashion keywords with how often people search them in the UK and US.",
    steps: ["Search or filter the keywords.", "Click UK or US to open Google Shopping for that keyword.", "Tick up to 5 keywords to compare them."],
    when: "When you look for products or competitors",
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
    what: "Every refund, with exactly what went wrong. The Refund Report and Quality Checks use this list to see which products cause refunds and why.",
    steps: [
      "Pick the store, type the order number and click Find. Always click Find: then the products and the order are linked and Shopify can check the refund.",
      "Reason: pick the exact problem (QUALITY, SIZING, SHIPPING, FULFILMENT…). Goodwill is not a reason: it's how you paid.",
      "Exact problem: write in one or two sentences what went wrong with which product, and what was agreed. E.g. \"Seam on left sleeve ripped after first wash, photo in ticket. Agreed 30%.\"",
      "Refund type and percentage. Partial refund for a problem that doesn't get a full refund: follow the goodwill ladder (10/20/30% or 60/80/100% store credit, one step up only after a no).",
      "Paste the CommsLayer link, save, and refund it in Shopify.",
      "Check the status the next day: ✓ Refunded = Shopify confirms it. Not refunded / Partly = do it in Shopify. Can't check = refunded outside Shopify (e.g. PayPal)? Click ✓ I refunded it.",
    ],
    when: "After every refund; check the red bar once a day",
    who: "CS",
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
