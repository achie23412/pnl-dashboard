// The shop's price of a product, from its sales in the catalog: at the listed price, before discount. sales_revenue is
// after discount, so revenue ÷ units came out under the real price of a product sold with a discount code (audit, 22 Dec
// 2026). list_revenue is only there when a discount was given. null = no sales. Tests: tests/list-price.test.mjs
export function soldListPrice(p: { units_sold: number; sales_revenue: number; list_revenue?: number }): number | null {
  const rev = p.list_revenue ?? p.sales_revenue
  return rev > 0 && p.units_sold > 0 ? Math.round((rev / p.units_sold) * 100) / 100 : null
}
