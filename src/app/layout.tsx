import type { Metadata } from "next"
import "./globals.css"
import { SmoothNav } from "@/components/SmoothNav"
import { NavBar } from "@/components/NavBar"
import { UpdateWatcher } from "@/components/UpdateWatcher"

export const metadata: Metadata = {
  title: "Dashboard",
  description: "E-commerce Profit & Loss Dashboard",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" style={{ colorScheme: "dark" }}>
      <head>
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <SmoothNav />
        <NavBar />
        <UpdateWatcher />
        <div className="main-offset">{children}</div>
      </body>
    </html>
  )
}
