"use client"
import { PageShell } from "@/components/PageShell"
import SupplierCasesPanel from "@/components/SupplierCasesPanel"
import { OrderLookup } from "@/components/OrderLookup"

// Customer service + Keano: every open supplier case (USAdrop, ShipGoods) with buttons. The Slack message follows by itself.
export default function SupplierChatsPage() {
  return (
    <PageShell title="Supplier Chats" breadcrumb="Customer Service → Supplier Chats" description="Every order or product problem that's with USAdrop or ShipGoods. 'Needs us' is your list: email the customer, fill in the correct address, resend or refund. The buttons update the supplier's Slack message; never type a format in Slack.">
      <OrderLookup />
      <SupplierCasesPanel />
    </PageShell>
  )
}
