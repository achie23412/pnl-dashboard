// Where a competitor keeps its size chart (src/lib/chart-sources.ts). Cases are cut from real competitor pages and
// app answers seen on 18 Dec 2026. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { pageTables, chartImages, kiwiParams, kiwiTables, scaleChartParams, scaleChartTables, tablesText } from "../src/lib/chart-sources.ts"

test("a size table in the page HTML is read; a spec table is not", () => {
  const html = `<table><tr><th>Detail</th><th>Specification</th></tr><tr><td>Fit</td><td>Regular</td></tr><tr><td>Gender</td><td>Men</td></tr></table>
  <div class="size-chart"><table><tr><th>Size</th><th>Bust (cm)</th><th>Length (cm)</th></tr>
  <tr><td>S</td><td>100</td><td>67.5</td></tr><tr><td>M</td><td>104</td><td>68.5</td></tr></table></div>`
  const t = pageTables(html)
  assert.equal(t.length, 1)
  assert.deepEqual(t[0].rows, [["Size", "Bust (cm)", "Length (cm)"], ["S", "100", "67.5"], ["M", "104", "68.5"]])
})

test("cells with inch and cm spans keep both, entities decoded, the same table twice counts once", () => {
  const one = `<table><tr><th>Size</th><th>Bust</th></tr><tr><td>XS</td><td><span>31&ndash;32 in</span><span>79&ndash;81 cm</span></td></tr><tr><td>S</td><td>33&#8211;35 in</td></tr></table>`
  const t = pageTables(one + one)
  assert.equal(t.length, 1)
  assert.equal(t[0].rows[1][1], "31–32 in 79–81 cm")
  assert.equal(t[0].rows[2][1], "33–35 in")
})

test("Kiwi Sizing: the page's settings become the API request; the answer becomes a table with units", () => {
  const html = `<script>KiwiSizing.shop = "ufzdjy-ut.myshopify.com";
  KiwiSizing.data = {
    collections: "692282720600",
    tags: "Jackets,Women",
    product: "16113142301016",
    vendor: "The Clarke Family",
    type: "Jackets",
    title: "Adelaide | Floral \\/ Patchwork Jacket",
  };</script>`
  assert.deepEqual(kiwiParams(html), { shop: "ufzdjy-ut.myshopify.com", product: "16113142301016", title: "Adelaide | Floral / Patchwork Jacket", tags: "Jackets,Women", type: "Jackets", vendor: "The Clarke Family", collections: "692282720600" })
  const h = (v) => ({ type: "header", value: v, unitType: "string" })
  const c = (v) => ({ type: "single", value: v, unitType: "in" })
  const t = kiwiTables({ sizings: [{ name: "Cozy Bloom Jackets", isEnabled: true, tables: { s1: { data: [[h("Size"), h("Bust"), h("Length")], [h("XS"), c("39.4"), c("29.1")], [h("S"), c("41.3"), c("29.5")]] } } }] })
  assert.equal(t.length, 1)
  assert.equal(t[0].name, "Cozy Bloom Jackets")
  assert.deepEqual(t[0].rows, [["Size", "Bust", "Length"], ["XS", "39.4 in", "29.1 in"], ["S", "41.3 in", "29.5 in"]])
  assert.deepEqual(kiwiTables({ sizings: [] }), [])
  assert.equal(kiwiParams("<html>no kiwi</html>"), null)
})

test("ScaleChart: product id and shop from the page; the table from the chart's content", () => {
  const html = `<script>Shopify.shop = "uwciuw-4k.myshopify.com";</script><script>window.scalechart_product_id = "15452578545815";</script>`
  assert.deepEqual(scaleChartParams(html), { shop: "uwciuw-4k.myshopify.com", productId: "15452578545815" })
  const content = JSON.stringify({ sections: [{ type: "visual_guide", data: {} }, { type: "table", data: { headers: ["Size", "Length (cm)", "Bust (cm)"], rows: [["XS", "146", "80"], ["S", "147", "84"]] } }] })
  const t = scaleChartTables({ chart: { name: "Women's Fitted Strapless Floral Maxi Dress", unit: "cm", content } })
  assert.equal(t.length, 1)
  assert.deepEqual(t[0].rows, [["Size", "Length (cm)", "Bust (cm)"], ["XS", "146", "80"], ["S", "147", "84"]])
  assert.match(tablesText(t), /^Chart 1, from the ScaleChart app \(this product's own chart, unit cm\) "Women's Fitted Strapless Floral Maxi Dress":\nSize \| Length \(cm\) \| Bust \(cm\)\nXS \| 146 \| 80/)
})

test("chart pictures: near the size guide words or named so; no icons", () => {
  const html = `<img src="//cdn.shop.com/files/logo.png"><button>Size Guide</button><div class="modal"><img src="//store.com/cdn/shop/files/guide-dress.jpg?v=1&width=400"></div>
  <img alt="Size chart" data-src="/cdn/shop/files/chart2.webp">`
  assert.deepEqual(chartImages(html, "https://store.com"), ["https://store.com/cdn/shop/files/chart2.webp", "https://store.com/cdn/shop/files/guide-dress.jpg?v=1"])
})

test("a store's German version of the chart is still found", () => {
  const html = `<table><tr><th>Größe</th><th>Brust</th><th>Taille</th></tr><tr><td>S</td><td>84–89 cm</td><td>69–74 cm</td></tr><tr><td>M</td><td>89–94 cm</td><td>74–79 cm</td></tr></table>`
  assert.equal(pageTables(html).length, 1)
})

test("shoe sizes as plain numbers: copied only when one size system has them all", async () => {
  const { sizeSystemClear } = await import("../src/lib/chart-sources.ts")
  const boots = { from: "a table on the product page", rows: [["UK", "US", "EU", "Foot length"], ...[3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8].map((uk) => [String(uk), String(uk + 2), "38", "9.3"])] }
  const ours = ["4", "4.5", "5", "5.5", "6", "6.5", "7", "7.5", "8", "8.5", "9", "9.5", "10", "10.5", "11"]
  assert.equal(sizeSystemClear(boots, ours), false) // UK 3-8, US 5-10: neither has 4-11
  assert.equal(sizeSystemClear(boots, ["5", "6", "7"]), false) // both UK and US have these: still a guess
  assert.equal(sizeSystemClear(boots, ["9", "9.5", "10"]), true) // only US goes up to 10
  assert.equal(sizeSystemClear({ from: "x", rows: [["US", "Foot length"], ["6", "9.4"], ["6.5", "9.5"]] }, ["6", "6.5"]), true) // one system
  assert.equal(sizeSystemClear(boots, ["S", "M"]), true) // letter sizes: not this check
  assert.equal(sizeSystemClear(undefined, ours), true) // photo or description: the prompt's rule
})
