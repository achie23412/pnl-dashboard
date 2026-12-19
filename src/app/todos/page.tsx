"use client"
// To-do: everything that needs doing today in one list (from the data, the SOPs, the Calendar and
// every page's alerts) plus our own tasks. Same list as on the Calendar.
import { PageShell } from "@/components/PageShell"
import { TodoPanel } from "@/components/TodoPanel"

export default function TodosPage() {
  return (
    <PageShell title="To-do" breadcrumb="Home → To-do">
      <TodoPanel progress />
    </PageShell>
  )
}
