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
    <html lang="en" style={{ colorScheme: "dark" }} suppressHydrationWarning>
      <head>
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        {/* Folded menu: read the choice before the first paint, so the page doesn't jump */}
        <script dangerouslySetInnerHTML={{ __html: `try{if(localStorage.getItem("menu-folded")==="1")document.documentElement.dataset.menu="folded"}catch(e){}` }} />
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
