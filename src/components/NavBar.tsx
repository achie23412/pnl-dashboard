"use client"
import { readCache, writeCache } from "@/lib/cached-state"
import { loadTodoCounts, noteDataChange, todoListShown, TODO_PAGES_CACHE, TODO_PAGES_EVENT, TODO_RELOAD_MS, type TodoPages } from "@/lib/todo-pages"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useState, useEffect, useRef } from "react"
import { db } from "@/lib/db-client"
import { CS_PAGES } from "@/lib/cs-access"
import { SUPPLIER_PAGES } from "@/lib/supplier-access"
import { fireLive, isUserEditing, liveListenerCount, isChangeRequest, LIVE_EVENT } from "@/lib/live"
import { badgeWait } from "@/lib/badge-wait"
import type { CronState } from "@/lib/cron-health"
import { useStoreSearch } from "@/lib/use-store-search"
import { productsFirst } from "@/lib/search-rank"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { CommandSearch, type SearchPage } from "@/components/CommandSearch"
import { OPEN_SEARCH_EVENT } from "@/lib/command-search"

// Pages re-read their saved data every 3 minutes, the same as the fastest sync (Shopify), so nothing new is missed; a save
// in any tab still reloads at once. Was every minute (Supabase disk IO + egress over the free plan, 15 Dec 2026).
const TICK_MS = 3 * 60_000
const SYNC_MS = 10 * 60_000 // a full data sync every 10 minutes while the dashboard is open
const SYNC_LOCK = "pnl-live-sync-at" // shared by all open tabs, so only one of them syncs
// Fast sync per source while the dashboard is open (see /api/live-sync)
const FAST_MS = { shopify: 3 * 60_000, google: 15 * 60_000, gmc: 10 * 60_000 }

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))}s ago` : `${Math.round(ms / 60_000)} min ago`)
const lockAt = () => {
  try {
    return Number(localStorage.getItem(SYNC_LOCK) || 0)
  } catch {
    return 0
  }
}
const setLock = (t: number) => {
  try {
    localStorage.setItem(SYNC_LOCK, String(t))
  } catch {}
}

function Icon({ d, size = 14 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  )
}

function CoachIcon() {
  return <Icon d="M12 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z M4 22a8 8 0 0 1 16 0" />
}
function SearchIcon() {
  return <Icon d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35" />
}
function ArchiveIcon() {
  return <Icon d="M21 8v13H3V8 M1 3h22v5H1z M10 12h4" />
}
function ShieldIcon() {
  return <Icon d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z M9 12l2 2 4-4" />
}
function TrendIcon() {
  return <Icon d="M23 6l-9.5 9.5-5-5L1 18 M17 6h6v6" />
}
function LadderIcon() {
  return <Icon d="M7 2v20 M17 2v20 M7 6h10 M7 11h10 M7 16h10" />
}
function TargetIcon() {
  return <Icon d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" />
}
// Hand-drawn: a box with a speech bubble (supplier issues to talk through)
function SupplierIssueIcon() {
  return <Icon d="M3 10l7-4 7 4v7l-7 4-7-4z M3 10l7 4 7-4 M10 14v7 M15 3h6v4h-3l-2 2V7h-1z" />
}
// Hand-drawn: a price tag (products waiting for a supplier quote)
function QuoteTagIcon() {
  return <Icon d="M3 12V4h8l10 10-8 8z M7.5 8.5h.01" />
}
function HomeIcon() {
  return <Icon d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 22V12h6v10" />
}
function BriefingIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </svg>
  )
}
function ReportIcon() {
  return <Icon d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M16 13H8 M16 17H8 M10 9H8" />
}
function CalendarIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
      <line x1="16" y1="2" x2="16" y2="6" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </svg>
  )
}
function RulesIcon() {
  return <Icon d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2 M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z" />
}
function PerfIcon() {
  return <Icon d="M22 12h-4l-3 9L9 3l-3 9H2" />
}
function ProductsIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="21" r="1" />
      <circle cx="20" cy="21" r="1" />
      <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
    </svg>
  )
}
function PriceIcon() {
  return <Icon d="M12 1v22 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
}
function ImportIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}
function LaunchIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 19l4-4" />
      <path d="M14.5 4.5c2.5-1 4.5-1 5-0.5s0.5 2.5-0.5 5L13 16l-5-5 6.5-6.5z" />
      <path d="M8 11l-3 0.5L3 14l4 1" />
      <path d="M13 16l-0.5 3L10 21l-1-4" />
    </svg>
  )
}
function ListIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  )
}
function AlertIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  )
}
function ScannerIcon() {
  return <Icon d="M2 7l4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7 M4 12V7h16v5 M12 22V7 M2 12h20" />
}
function SeasonIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="5" />
      <line x1="12" y1="1" x2="12" y2="3" />
      <line x1="12" y1="21" x2="12" y2="23" />
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
      <line x1="1" y1="12" x2="3" y2="12" />
      <line x1="21" y1="12" x2="23" y2="12" />
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
    </svg>
  )
}
function CompetitorIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}
function PLIcon() {
  return <Icon d="M12 20V10 M18 20V4 M6 20v-4" />
}
function RefundReportIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <polyline points="1 4 1 10 7 10" />
      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </svg>
  )
}
function CashflowIcon() {
  return <Icon d="M2 17l10 5 10-5 M2 12l10 5 10-5 M12 2L2 7l10 5 10-5-10-5z" />
}
function InvoiceIcon() {
  return <Icon d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M12 18v-6 M9 15h6" />
}
function SupplierCostIcon() {
  return <Icon d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z M7 7h.01" />
}
function InboxIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </svg>
  )
}
function ChatIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 4H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3v4l5-4h8a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" />
      <line x1="7" y1="9" x2="17" y2="9" />
      <line x1="7" y1="13" x2="13" y2="13" />
    </svg>
  )
}
function RefundCSIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <polyline points="1 4 1 10 7 10" />
      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </svg>
  )
}
function StoreCreditIcon() {
  return <Icon d="M21 4H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z M1 10h22" />
}
function ReportsIcon() {
  return <Icon d="M18 20V10 M12 20V4 M6 20v-4" />
}
function QualityIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  )
}
function RiskyIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  )
}
function PriceDeductionIcon() {
  return <Icon d="M7 20l4-16m2 16l4-16 M3 8h18 M3 16h18" />
}
function OrderIssueIcon() {
  return <Icon d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
}
function SupplierCaseIcon() {
  return <Icon d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
}
function ShipmentIcon() {
  return <Icon d="M1 3h15v13H1z M16 8h4l3 3v5h-7V8z M5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z" />
}
function FulfillmentRiskIcon() {
  return <Icon d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01" />
}
function DisputeIcon() {
  return <Icon d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9 M12 2a2 2 0 0 0-2 2v0a2 2 0 0 0 2 2 2 2 0 0 0 2-2v0a2 2 0 0 0-2-2z" />
}
function SettingsIcon() {
  return <Icon d="M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.6 15a1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.6a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
}
function TeamIcon() {
  return <Icon d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75" />
}
function WorkflowIcon() {
  return <Icon d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2" />
}
function KeywordIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7V4h16v3" />
      <path d="M9 20h6" />
      <path d="M12 4v16" />
    </svg>
  )
}
function SparkleIcon() {
  return <Icon d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z" />
}
function ResearchIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  )
}

interface NavItem {
  href: string
  label: string
  icon: React.ReactNode
  badge?: number
}

interface NavSection {
  label: string
  items: NavItem[]
  collapsible?: boolean
}

// Extra words the sidebar search matches, beyond the page name and section.
const SEARCH_WORDS: Record<string, string> = {
  "/": "home overview pnl profit roas revenue spend kpi alerts today",
  "/daily-report": "day yesterday coach report profit %",
  "/coach-report": "coach slack daily post screenshot day by day profit loss kevin ascend",
  "/slack-overview": "slack overview messages answered not answered open no reply supplier replies credits money back refund usadrop shipgoods",
  "/calendar": "events todo to-do tasks must do season holiday black friday shipping cutoff",
  "/opportunities": "competitor products launch season approve research trends new products",
  "/product-launch": "launch publish put live go live batch batches ready drafts per store schedule plan days",
  "/product-importer": "import kopy listing redo listing gmc pre-launch scanner merchant center check draft shopify",
  "/product-actions": "product actions roas trend 7 14 30 90 days all time dropping stopped rising alerts rules drafting system draft sop kill exclude remove offline adgain problems fix performance roas breakeven be roas margin cogs winners threshold aov weekly cleanup status scale review price prices pricing markup price suggestions raise lower",
  "/competitors": "competitor tracker trendtrack stores visits trustpilot",
  "/meta-brands": "meta brands branded dropship stores facebook ads inspiration inspo competitors creatives",
  "/keyword-maker": "keywords competitors keyword research find competitors competitor finder keyword maker search volume trends google shopping find new stores research",
  "/price-ladder": "price ladder steps increase slow gradual",
  "/season-board": "season seasonal calendar trends",
  "/gmc-health": "gmc merchant center disapproved disapproval counterfeit feed limit price suggestion google health",
  "/insights": "insights adgain roas per product size colour variant spend clicks google conversions refunds break even take size offline",
  "/performance": "product performance adgain dashboard cost cv conversion value qty refunds clicks ctr cpc cpa roas 7 14 30 days ber break even trend export csv filters presets columns draft",
  "/google-scaling": "google ads scaling scale budget pmax test campaign exclude exclusions winners winner campaign brand search roas cpc oak ascend sop",
}


const NAV_SECTIONS: NavSection[] = [
  {
    label: "HOME",
    items: [
      { href: "/", label: "Home", icon: <BriefingIcon /> },
      { href: "/todos", label: "To-do", icon: <ListIcon /> },
      { href: "/daily-report", label: "Daily Report", icon: <ReportIcon /> },
      { href: "/coach-report", label: "Coach Report", icon: <CoachIcon /> },
      { href: "/calendar", label: "Calendar", icon: <CalendarIcon /> },
    ],
  },
  {
    // On its own, not between the customer service pages (owner, 29 Dec 2026: "make it its own page")
    label: "SLACK",
    items: [
      { href: "/slack-overview", label: "Slack Overview", icon: <ChatIcon /> },
    ],
  },
  {
    label: "FRONT END",
    items: [
      // In the order you work: find → list → check → measure → act.
      // 1. Find products
      { href: "/competitors", label: "Competitors", icon: <CompetitorIcon /> },
      { href: "/meta-brands", label: "Meta Brands", icon: <CompetitorIcon /> },
      { href: "/keyword-maker", label: "Find Competitors", icon: <ScannerIcon /> },
      { href: "/season-board", label: "Seasons", icon: <SeasonIcon /> },
      { href: "/opportunities", label: "Product Ideas", icon: <ProductsIcon /> },
      // 2. List them
      { href: "/product-importer", label: "Product Importer", icon: <ImportIcon /> },
      // 2b. Put them live (owner, 17 Dec 2026: ready products and batches per store on their own page)
      { href: "/product-launch", label: "Product Launch", icon: <LaunchIcon /> },
      // 3. Measure and act on what's live
      // GMC Health first (daily priority: rejected products and the feed counter), then the ranked fixes
      { href: "/gmc-health", label: "GMC Health", icon: <ShieldIcon /> },
      { href: "/product-actions", label: "Product Actions", icon: <AlertIcon /> },
      // Our own Adgain Insights: per product and per size / colour (owner, 21 Dec 2026)
      { href: "/insights", label: "Insights", icon: <PerfIcon /> },
      // Our own Adgain Dashboard page, with our break-even ROAS (owner, 22 Dec 2026)
      { href: "/performance", label: "Product Performance", icon: <TrendIcon /> },
      { href: "/price-ladder", label: "Price Ladder", icon: <LadderIcon /> },
      { href: "/google-scaling", label: "Google Ads Scaling", icon: <TrendIcon /> },
    ],
  },
  {
    label: "FINANCE",
    items: [
      // Overview first, then the money in/out, then the cost details.
      { href: "/profit-loss", label: "Profit & Loss", icon: <PLIcon /> },
      { href: "/cashflow", label: "Cashflow & Balance", icon: <CashflowIcon /> },
      { href: "/real-results", label: "Real Results", icon: <TargetIcon /> },
      { href: "/supplier-costs", label: "Supplier Costs", icon: <SupplierCostIcon /> },
      { href: "/cogs-invoices", label: "COGS Invoices", icon: <InvoiceIcon /> },
      { href: "/refund-report", label: "Refund Report", icon: <RefundReportIcon /> },
    ],
  },
  {
    label: "CUSTOMER SERVICE",
    items: [
      { href: "/inbox-queue", label: "Inbox Queue", icon: <InboxIcon /> },
      { href: "/supplier-chats", label: "Supplier Chats", icon: <InboxIcon /> },
      { href: "/refunds", label: "Refunds", icon: <RefundCSIcon /> },
      { href: "/store-credit", label: "Store Credit", icon: <StoreCreditIcon /> },
      { href: "/cs-reports", label: "Reports", icon: <ReportsIcon /> },
      { href: "/quality-checks", label: "Quality Checks", icon: <QualityIcon /> },
      { href: "/risky-products", label: "Risky Products", icon: <RiskyIcon /> },
      { href: "/price-deductions", label: "Price Deductions", icon: <PriceDeductionIcon /> },
    ],
  },
  {
    label: "SUPPLY CHAIN",
    items: [
      { href: "/order-issues", label: "Order Issues", icon: <OrderIssueIcon /> },
      { href: "/supplier-cases", label: "Supplier Cases", icon: <SupplierCaseIcon /> },
      { href: "/shipments", label: "Shipments", icon: <ShipmentIcon /> },
      { href: "/fulfillment-risks", label: "Fulfillment Risks", icon: <FulfillmentRiskIcon /> },
      { href: "/supplier-issues", label: "USAdrop Issues", icon: <SupplierIssueIcon /> },
      { href: "/quotations", label: "Ready for Quotation", icon: <QuoteTagIcon /> },
    ],
  },
  {
    label: "DISPUTES & CHARGEBACKS",
    items: [
      { href: "/disputes", label: "Disputes / Chargebacks", icon: <DisputeIcon /> },
    ],
  },
  {
    label: "",
    items: [
      { href: "/advisor", label: "Advisor", icon: <SparkleIcon /> },
      { href: "/team-hub", label: "Team Hub", icon: <TeamIcon /> },
      { href: "/workflows", label: "Workflows", icon: <WorkflowIcon /> },
      { href: "/store-settings", label: "Store Settings", icon: <SettingsIcon /> },
    ],
  },
]

type StoreSummary = {
  stores: number
  products: number
  live: number
  disapproved: number
  gmc: number
  perStore: { store: string; products: number | null; live: number | null; disapproved: number; gmc: number | null; error: string | null }[]
}

const STORE_SUMMARY_CACHE = "pnl:store-summary"
function StoreSelector({ enabled }: { enabled: boolean }) {
  const [s, setS] = useState<StoreSummary | null>(null)
  useEffect(() => {
    if (!enabled) return
    // The last numbers show at once (no "Loading…" after a reload), then the fresh ones replace them
    const last = readCache<StoreSummary>(STORE_SUMMARY_CACHE)
    if (last) setS((cur) => cur || last)
    const load = () =>
      fetch("/api/store-summary")
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j) { setS(j); writeCache(STORE_SUMMARY_CACHE, j) } })
        .catch(() => {})
    load()
    window.addEventListener("pnl-refreshed", load)
    return () => window.removeEventListener("pnl-refreshed", load)
  }, [enabled])
  const n = (v: number) => v.toLocaleString("en-GB")
  const tip = s
    ? s.perStore
        .map((r) => (r.error ? `${storeLabel(r.store)}: could not load` : `${storeLabel(r.store)}: ${n(r.live || 0)} live of ${n(r.products || 0)}${r.disapproved ? ` · ${n(r.disapproved)} disapproved product${r.disapproved === 1 ? "" : "s"} in GMC` : ""}${r.gmc != null ? ` · ${n(r.gmc)} in GMC feed` : ""}`))
        .join("\n")
    : undefined
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 mx-2.5 rounded-lg cursor-pointer"
      title={tip}
      style={{
        background: "rgba(255,255,255,0.04)",
        border: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      <div
        className="w-7 h-7 rounded-[8px] flex items-center justify-center text-[10.5px] font-bold shrink-0"
        style={{ background: "var(--accent)", color: "#fff" }}
      >
        All
      </div>
      <div>
        <div className="text-[12.5px] font-medium" style={{ color: "var(--text)" }}>All stores</div>
        <div className="text-[11px] leading-[15px]" style={{ color: "var(--text-dim)" }}>
          {s ? `${n(s.live)} live of ${n(s.products)}` : "Loading…"}
          {s && s.disapproved > 0 && (
            <>
              <br />
              <Link href="/gmc-health" className="underline" style={{ color: "var(--red)" }} title="Open GMC Health to fix these products">
                {n(s.disapproved)} disapproved
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function NavBar() {
  const pathname = usePathname()
  const router = useRouter()
  const [query, setQuery] = useState("")
  const searchRef = useRef<HTMLInputElement>(null)
  const [searching, setSearching] = useState(false) // the search box has the cursor
  const [pick, setPick] = useState(0) // highlighted result (arrow keys)
  const enterWaiting = useRef(false) // Enter pressed before the results were in
  // Folded menu: icons only, the choice is kept on this computer (the look itself is in globals.css, data-menu)
  const [folded, setFolded] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false) // the updates box: one line, details on click
  useEffect(() => { setFolded(document.documentElement.dataset.menu === "folded") }, [])
  const fold = (on: boolean) => {
    setFolded(on)
    if (on) document.documentElement.dataset.menu = "folded"
    else delete document.documentElement.dataset.menu
    try { localStorage.setItem("menu-folded", on ? "1" : "0") } catch {}
  }
  const [lastRefresh, setLastRefresh] = useState<string | null>(null)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [supplierBadge, setSupplierBadge] = useState(0)
  // Supplier Costs says its own count (ticking a line) so the sidebar never differs from the list
  useEffect(() => {
    const on = (e: Event) => setSupplierBadge(Number((e as CustomEvent<number>).detail) || 0)
    window.addEventListener("supplier-cogs-count", on)
    return () => window.removeEventListener("supplier-cogs-count", on)
  }, [])
  const [issueBadge, setIssueBadge] = useState(0)
  const [quoteBadge, setQuoteBadge] = useState(0)
  const quoteCountAt = useRef(0) // when that page last sent its count: an older answer to the menu doesn't replace it
  // Ready for Quotation sends its own count while it is open, as Supplier Costs does (31 Dec 2026)
  useEffect(() => {
    const on = (e: Event) => { quoteCountAt.current = Date.now(); setQuoteBadge(Number((e as CustomEvent<number>).detail) || 0) }
    window.addEventListener("quotations-count", on)
    return () => window.removeEventListener("quotations-count", on)
  }, [])
  const [todoCounts, setTodoCounts] = useState<Record<string, number>>({})
  const pageCountsAt = useRef(0) // when the To-do list or Home last sent its counts
  useEffect(() => {
    const on = (e: Event) => {
      pageCountsAt.current = Date.now()
      setTodoCounts((e as CustomEvent<TodoPages>).detail.counts)
    }
    window.addEventListener(TODO_PAGES_EVENT, on)
    return () => window.removeEventListener(TODO_PAGES_EVENT, on)
  }, [])
  // undefined = not known yet; "cs" sees only the customer service pages
  const [role, setRole] = useState<string | null | undefined>(undefined)
  const loaded = useRef(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // "Refresh now": runs the full data refresh (same as the hourly job), then tells open pages to reload
  const refreshNow = async () => {
    setRefreshing(true)
    setRefreshMsg(null)
    try {
      const res = await fetch("/api/refresh-now", { method: "POST" })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || `Refresh failed (${res.status})`)
      const { data } = await db.from("refresh_log").select("completed_at").order("completed_at", { ascending: false }).limit(1)
      if (data?.[0]?.completed_at) setLastRefresh(data[0].completed_at)
      setRefreshMsg({ ok: true, text: j.errors?.length ? `Done, with ${j.errors.length} warning${j.errors.length === 1 ? "" : "s"}` : "All data refreshed" })
      setLock(Date.now())
      window.dispatchEvent(new Event("pnl-refreshed"))
      fireLive("sync")
      setLastRead(Date.now())
      // Pages that reload themselves (live) update in place; any other page does a full reload
      if (pathname !== "/daily-report" && liveListenerCount() === 0) setTimeout(() => window.location.reload(), 1200)
    } catch (e) {
      setRefreshMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setRefreshing(false)
    }
  }

  // ---- Live sync ----
  // Every minute (tab visible, not typing): pages re-read their data. Coming back to the tab: same.
  // Every 10 minutes (owner/coach, one tab only): the full data sync, then pages reload.
  const [lastRead, setLastRead] = useState<number | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const lastTick = useRef(Date.now())
  const busy = useRef(false)
  const laneBusy = useRef<Record<string, boolean>>({})
  const [laneAt, setLaneAt] = useState<Record<string, string>>({})
  const cogsAt = useRef<string | null>(null)
  // Automations (scheduled jobs): last run and OK / failed / late, read every 5 minutes (owner, 17 Dec 2026)
  const [autos, setAutos] = useState<CronState[] | null>(null)
  // Product Launch: stores whose new listings aren't all live yet today (from 12:00 Amsterdam), a red count in the menu
  const [launchDue, setLaunchDue] = useState(0)
  const live = pathname !== "/login" && role !== undefined && role !== null
  const canSync = role === "owner" || role === "coach"

  const readLastRefresh = async () => {
    const { data } = await db.from("refresh_log").select("completed_at").order("completed_at", { ascending: false, nullsFirst: false }).limit(1)
    const at = data?.[0]?.completed_at as string | undefined
    if (at) setLastRefresh(at)
    return at ? Date.parse(at) : 0
  }

  useEffect(() => {
    if (!live) return
    const tick = (reason: "tick" | "focus") => {
      lastTick.current = Date.now()
      setLastRead(Date.now())
      fireLive(reason)
    }
    const autoSync = async () => {
      if (!canSync || busy.current || refreshing) return
      if (Date.now() - lockAt() < SYNC_MS) return // another tab (or this one) synced recently
      const last = await readLastRefresh().catch(() => 0)
      if (Date.now() - last < SYNC_MS) return // the hourly job or a manual refresh just ran
      busy.current = true
      setLock(Date.now())
      setSyncing(true)
      try {
        const res = await fetch("/api/refresh-now", { method: "POST" })
        if (res.ok || res.status === 429) {
          await readLastRefresh().catch(() => 0)
          window.dispatchEvent(new Event("pnl-refreshed"))
          lastTick.current = Date.now()
          setLastRead(Date.now())
          fireLive("sync")
        }
      } catch {
        // try again at the next 10-minute mark
      } finally {
        busy.current = false
        setSyncing(false)
      }
    }
    // Fast lanes: Shopify every 3 min, Google Ads every 5, GMC every 10 (today + 2 days only).
    // The server also refuses a lane that ran too recently, so many tabs/users don't add API calls.
    const fastLane = async (what: keyof typeof FAST_MS) => {
      if (!canSync || laneBusy.current[what]) return
      const lockKey = `pnl-live-${what}`
      let at = 0
      try { at = Number(localStorage.getItem(lockKey) || 0) } catch {}
      if (Date.now() - at < FAST_MS[what]) return
      try { localStorage.setItem(lockKey, String(Date.now())) } catch {}
      laneBusy.current[what] = true
      try {
        const res = await fetch(`/api/live-sync?what=${what}`, { method: "POST" })
        const j = await res.json().catch(() => ({}))
        if (res.ok && !j.skipped) {
          setLaneAt((m) => ({ ...m, [what]: j.ran_at || new Date().toISOString() }))
          if (what !== "google") window.dispatchEvent(new Event("pnl-refreshed")) // sidebar store card
          lastTick.current = Date.now()
          setLastRead(Date.now())
          fireLive("sync")
        } else if (j.ran_at) setLaneAt((m) => ({ ...m, [what]: j.ran_at }))
      } catch {
        // next round
      } finally {
        laneBusy.current[what] = false
      }
    }
    // A cost change (invoice, quote, USAdrop price) rebuilds Profit & Loss's daily costs in its own run
    // (lib/pnl-refresh.ts); when that run's stamp moves, every open page reloads (owner, 17 Dec 2026: "fully sync always")
    const checkCogs = () => {
      if (!canSync || document.visibilityState !== "visible") return
      fetch("/api/live-sync", { cache: "no-store" }).then((r) => r.json()).then((j) => {
        const at = ((j.status || []) as { key: string; ran_at: string }[]).find((s) => s.key === "live-cogs")?.ran_at || ""
        if (cogsAt.current !== null && at && at !== cogsAt.current) {
          window.dispatchEvent(new Event("pnl-refreshed"))
          lastTick.current = Date.now()
          setLastRead(Date.now())
          fireLive("sync")
        }
        cogsAt.current = at
      }).catch(() => {})
    }
    const loop = () => {
      setNow(Date.now())
      checkCogs()
      // Syncing keeps going while the tab is in the background or the window is minimised;
      // only the page reload waits until the tab is visible again (it reloads then, see onVisible).
      fastLane("shopify")
      fastLane("google")
      fastLane("gmc")
      autoSync()
      if (document.visibilityState !== "visible") return
      if (Date.now() - lastTick.current >= TICK_MS && !isUserEditing()) tick("tick")
    }
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastTick.current >= TICK_MS && !isUserEditing()) tick("focus")
    }
    const id = setInterval(loop, 15_000)
    const first = setTimeout(loop, 3_000) // start the fast lanes soon after opening, not after 15 s
    document.addEventListener("visibilitychange", onVisible)
    const readLaunch = () => { if (canSync) fetch("/api/launch-reminder").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j?.stores) setLaunchDue((j.stores as { due: boolean }[]).filter((x) => x.due).length) }).catch(() => {}) }
    const readAutos = () => {
      if (!canSync) return
      fetch("/api/automations").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j?.jobs) setAutos(j.jobs) }).catch(() => {})
      readLaunch()
    }
    readAutos()
    const autosId = setInterval(readAutos, 5 * 60_000)
    // Product Launch says when products went live, so the red count drops at once
    window.addEventListener("pnl-launch-changed", readLaunch)
    if (canSync) fetch("/api/live-sync").then((r) => r.json()).then((j) => {
      const m: Record<string, string> = {}
      for (const s of (j.status || []) as { key: string; ran_at: string }[]) m[s.key.replace("live-", "")] = s.ran_at
      setLaneAt(m)
    }).catch(() => {})
    return () => {
      clearInterval(id)
      clearInterval(autosId)
      window.removeEventListener("pnl-launch-changed", readLaunch)
      clearTimeout(first)
      document.removeEventListener("visibilitychange", onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, canSync, refreshing])

  // Instant refresh after a change: when a save/tick/delete in the dashboard succeeds, every open page
  // reloads its data now, and other open tabs are told too. (Changes on another device show within a minute.)
  useEffect(() => {
    if (!live) return
    const chan = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("pnl-live") : null
    let pending: ReturnType<typeof setTimeout> | null = null
    let lastChange = 0
    const changed = (broadcast: boolean) => {
      if (pending) return
      // At most once every 3 s; a short wait lets several saves in a row become one reload
      const wait = Math.max(400, 3000 - (Date.now() - lastChange))
      pending = setTimeout(() => {
        pending = null
        lastChange = Date.now()
        lastTick.current = Date.now()
        setLastRead(Date.now())
        fireLive("change")
        if (broadcast) chan?.postMessage("change")
      }, wait)
    }
    // Another tab's save may have changed what the pages flag: the next to-do read asks for fresh page data
    if (chan) chan.onmessage = (e) => { if (e.data === "change") { noteDataChange(); changed(false) } }
    const original = window.fetch
    const watched: typeof window.fetch = async (input, init) => {
      const res = await original(input, init)
      try {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase()
        if (res.ok && isChangeRequest(url, method, init?.body)) {
          // A to-do tick changes no page's data; any other save does (lib/todo-pages.ts issuesUrl)
          if (!new URL(url, window.location.origin).pathname.startsWith("/api/todos")) noteDataChange()
          changed(true)
        }
      } catch {}
      return res
    }
    window.fetch = watched
    return () => {
      if (window.fetch === watched) window.fetch = original
      if (pending) clearTimeout(pending)
      chan?.close()
    }
  }, [live])

  // The menu is mounted on /login before anyone is logged in, so load once on the first page after it
  useEffect(() => {
    if (pathname === "/login" || loaded.current) return
    loaded.current = true
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((j) => {
        const r: string | null = j.role ?? null
        setRole(r)
        // USAdrop Issues: red count of issues waiting on this login (owner: on Keano; supplier: on USAdrop)
        if (r === "owner" || r === "supplier") {
          let countedAt = 0
          const issuesBadge = () => { countedAt = Date.now(); fetch("/api/supplier-issues?count=1").then((x) => (x.ok ? x.json() : null)).then((j) => { if (j) setIssueBadge(Number(j.waiting) || 0) }).catch(() => {}) }
          issuesBadge()
          setInterval(issuesBadge, 120000)
          // Ready for Quotation: what USAdrop still has to quote, the same number as the page's To quote tab
          const quotesBadge = () => { const started = (countedAt = Date.now()); fetch("/api/quotations?count=1").then((x) => (x.ok ? x.json() : null)).then((j) => { if (j && quoteCountAt.current <= started) setQuoteBadge(Number(j.to_quote) || 0) }).catch(() => {}) }
          quotesBadge()
          setInterval(quotesBadge, 300000)
          // Also soon after a save, so the number drops when the work is done (lib/badge-wait.ts; audit, 22 Dec 2026)
          let recount: ReturnType<typeof setTimeout> | null = null
          window.addEventListener(LIVE_EVENT, (e) => {
            const wait = badgeWait((e as CustomEvent).detail?.reason, Date.now(), countedAt)
            if (wait === null || recount) return
            recount = setTimeout(() => { recount = null; issuesBadge(); quotesBadge() }, wait)
          })
        }
        if (r === "cs" || r === "supplier") return
        let badgeAt = 0
        const badge = () => {
          badgeAt = Date.now()
          fetch("/api/supplier-data")
            .then((res) => res.json())
            .then((d) => {
              // null = the ticks couldn't be read: the number that is there stays (audit, 22 Dec 2026)
              if (d.summary?.cogs_list_open != null) setSupplierBadge(d.summary.cogs_list_open)
            })
            .catch(() => {})
        }
        badge()
        // Grey dots: the To-do list's open items per page. Use today's saved list; else load it once here.
        const cached = readCache<TodoPages>(TODO_PAGES_CACHE)
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
        if (cached && cached.today === day) setTodoCounts(cached.counts)
        // The calendar's must-dos count too, so the menu, Home and the To-do page say the same number (lib/todo-pages.ts)
        let todosAt = 0
        let todosRead: number | null = null
        const loadTodos = () => {
          // The To-do list or Home is on screen: it sends its own counts (the same list), no second read
          if (todoListShown()) return
          const started = (todosAt = Date.now())
          loadTodoCounts(todosRead)
            .then((v) => {
              if (!v) return // not read: the next read still asks for fresh page data (audit, 22 Dec 2026)
              todosRead = started
              // The To-do list or Home sent newer counts meanwhile (a tick): those stay
              if (pageCountsAt.current > started) return
              writeCache(TODO_PAGES_CACHE, v)
              setTodoCounts(v.counts)
            })
            .catch(() => {})
        }
        if (!cached || cached.today !== day) loadTodos()
        // After a data sync (every ~3 minutes: Shopify lane, cost stamps, the 10-minute sync): at most every 10 minutes.
        // Each read redid the Slack channel check, a Shopify refund check and ShipGoods (audit, 20 Dec 2026).
        window.addEventListener("pnl-refreshed", () => {
          if (Date.now() - badgeAt >= TODO_RELOAD_MS) badge()
          if (Date.now() - todosAt >= TODO_RELOAD_MS) loadTodos()
        })
        // After a save or a tick anywhere: soon, at most every 30 s (a burst of saves is one read at its end)
        let soon: ReturnType<typeof setTimeout> | null = null
        window.addEventListener(LIVE_EVENT, (e) => {
          if ((e as CustomEvent).detail?.reason !== "change" || soon) return
          soon = setTimeout(() => { soon = null; badge(); loadTodos() }, Math.max(0, 30_000 - (Date.now() - Math.max(todosAt, badgeAt))))
        })
      })
      .catch(() => setRole(null))
    db.from("refresh_log")
      .select("completed_at")
      .order("completed_at", { ascending: false })
      .limit(1)
      .then(({ data }) => {
        if (data?.[0]?.completed_at) setLastRefresh(data[0].completed_at)
      })
  }, [pathname])

  // "/" puts the cursor in the menu's search. Cmd+K / Ctrl+K opens the search box in the middle of the screen
  // (CommandSearch listens to it itself, owner 20 Dec 2026).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        openSearch()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const openSearch = () => {
    fold(false)
    setMobileOpen(true) // phone: the search is in the menu
    searchRef.current?.focus(); searchRef.current?.select() // at once: what you type right after Cmd+K must not get lost
  }

  // Orders, customers and products next to the pages (owner, 19 Dec 2026)
  const { found, busy: finding, error: findError } = useStoreSearch(query, role === "owner" || role === "coach" || role === "cs")
  const openOrder = (order: string, store: string) => {
    const text = `${order}`
    setQuery(""); setMobileOpen(false); searchRef.current?.blur()
    if (pathname === "/supplier-chats") window.dispatchEvent(new CustomEvent("find-order", { detail: text }))
    else router.push(`/supplier-chats?order=${encodeURIComponent(text)}&store=${encodeURIComponent(store)}`)
  }
  useEffect(() => { setPick(0); enterWaiting.current = false }, [query])
  useEffect(() => {
    if (enterWaiting.current && found?.orders[0] && !productsFirst(query, found.orders, found.products.length)) openOrder(found.orders[0].order, found.orders[0].store)
    if (found) enterWaiting.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found])

  const lastSync = Date.parse(laneAt.shopify || lastRefresh || "") || 0
  if (pathname === "/login") return null

  // All sections always open; the search box filters pages by name, section and keywords.
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = (section: NavSection, item: NavSection["items"][number]) => {
    if (!terms.length) return true
    const hay = `${item.label} ${section.label} ${item.href} ${SEARCH_WORDS[item.href] || ""}`.toLowerCase()
    return terms.every((t) => hay.includes(t))
  }
  const badgeMap: Record<string, number> = {}
  if (supplierBadge > 0) badgeMap["/supplier-costs"] = supplierBadge
  if (issueBadge > 0) badgeMap["/supplier-issues"] = issueBadge
  if (quoteBadge > 0) badgeMap["/quotations"] = quoteBadge
  if (launchDue > 0) badgeMap["/product-launch"] = launchDue
  // Customer service only sees its own pages (middleware blocks the rest anyway); nothing until the role is known
  const csPages: readonly string[] = CS_PAGES
  const supplierPages: readonly string[] = SUPPLIER_PAGES
  const allowed = (href: string) => (role === undefined ? false : role === "cs" ? csPages.includes(href) : role === "supplier" ? supplierPages.includes(href) : true)
  const visibleSections = NAV_SECTIONS.map((section) => ({
    section,
    items: section.items.filter((i) => allowed(i.href) && matches(section, i)).map((i) => badgeMap[i.href] ? { ...i, badge: badgeMap[i.href] } : i),
  })).filter((x) => x.items.length > 0)
  // The Cmd+K box gets the same pages, with their section and search words (owner, 20 Dec 2026)
  const sectionName = (s: string) => s.toLowerCase().replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase())
  const searchPages: SearchPage[] = NAV_SECTIONS.flatMap((section) =>
    section.items.filter((i) => allowed(i.href)).map((i) => ({ href: i.href, label: i.label, section: sectionName(section.label), words: SEARCH_WORDS[i.href], icon: i.icon })))
  // Every result in the order it shows, for the arrow keys and Enter
  const pageHits = terms.length ? visibleSections.flatMap((x) => x.items.map((i) => i.href)) : []
  const orderHits = found?.orders || []
  const productHits = found?.products || []
  const hitCount = pageHits.length + orderHits.length + productHits.length
  const goodsFirst = productsFirst(query, orderHits, productHits.length)
  const ordersAt = pageHits.length + (goodsFirst ? productHits.length : 0)
  const productsAt = pageHits.length + (goodsFirst ? 0 : orderHits.length)
  const openHit = (i: number) => {
    if (i < pageHits.length) { router.push(pageHits[i]); setQuery(""); setMobileOpen(false); searchRef.current?.blur(); return }
    const o = orderHits[i - ordersAt]
    if (o) return openOrder(o.order, o.store)
    const p = productHits[i - productsAt]
    if (p) window.open(p.url, "_blank", "noopener")
  }

  return (
    <>
      <CommandSearch pages={searchPages} can={{ orders: allowed("/supplier-chats"), products: role === "owner" || role === "coach" }} />

      {/* Mobile hamburger */}
      <button
        className="fixed top-4 left-4 z-[60] w-10 h-10 rounded-full flex items-center justify-center md:hidden"
        style={{ background: "rgba(28,28,30,0.85)", border: "1px solid rgba(255,255,255,0.1)" }}
        onClick={() => setMobileOpen(!mobileOpen)}
      >
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="var(--text)" strokeWidth={2} strokeLinecap="round">
          {mobileOpen
            ? <><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></>
            : <><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></>}
        </svg>
      </button>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

    <aside
      className={`side-nav fixed top-0 left-0 bottom-0 z-50 flex flex-col transition-transform md:translate-x-0 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}
      style={{
        width: "var(--sidebar-w)",
        background: "rgba(22,22,24,0.72)",
        backdropFilter: "saturate(180%) blur(30px)",
        WebkitBackdropFilter: "saturate(180%) blur(30px)",
        borderRight: "1px solid rgba(255,255,255,0.08)",
      }}
    >
      {/* Logo */}
      <div className="flex items-center gap-2.5 px-5 h-16 nav-head">
        <div
          className="nav-text w-8 h-8 rounded-[9px] flex items-center justify-center text-[13px] font-semibold shrink-0"
          style={{ background: "linear-gradient(180deg, #3a3a3c, #1c1c1e)", color: "#f5f5f7", boxShadow: "0 0 0 0.5px rgba(255,255,255,0.18) inset, 0 2px 6px rgba(0,0,0,0.4)" }}
        >
          D
        </div>
        <div className="nav-text mr-auto">
          <div className="text-[15px] font-semibold tracking-[-0.02em]" style={{ color: "var(--text)" }}>Dashboard</div>
          <div className="text-[11px]" style={{ color: "var(--text-dim)" }}>Operations</div>
        </div>
        {/* The menu folds to icons (owner, 19 Dec 2026) */}
        <button type="button" onClick={() => fold(!folded)} title={folded ? "Open the menu" : "Fold the menu to icons"} aria-label={folded ? "Open the menu" : "Fold the menu to icons"}
          className="hidden md:flex w-8 h-8 -mr-2 items-center justify-center rounded-lg transition-colors hover:bg-white/[0.06]" style={{ color: "var(--text-dim)" }}>
          <Icon size={16} d="M4 4h16v16H4z M9 4v16" />
        </button>
      </div>

      <div className="mx-3 h-px" style={{ background: "rgba(255,255,255,0.06)" }} />

      {/* Store selector */}
      <div className="py-2 nav-text">
        <StoreSelector enabled={pathname !== "/login" && role != null && role !== "cs" && role !== "supplier"} />
      </div>

      <div className="mx-3 h-px" style={{ background: "rgba(255,255,255,0.06)" }} />

      {/* Search: the box, or only its icon when the menu is folded */}
      <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT))} title="Search (⌘K)" aria-label="Search" className="nav-folded-only mx-auto w-9 h-9 items-center justify-center rounded-lg hover:bg-white/[0.05]" style={{ color: "var(--accent)" }}>
        <Icon size={16} d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.5-4.5" />
      </button>
      <div className="px-2.5 pt-2 nav-text">
        <div className="relative">
          <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth={2} strokeLinecap="round" className="absolute left-2.5 top-1/2 -translate-y-1/2">
            <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.5" y2="16.5" />
          </svg>
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { if (hitCount) openHit(pick); else if (finding) enterWaiting.current = true }
              if (e.key === "ArrowDown" && hitCount) { e.preventDefault(); setPick((n) => (n + 1) % hitCount) }
              if (e.key === "ArrowUp" && hitCount) { e.preventDefault(); setPick((n) => (n - 1 + hitCount) % hitCount) }
              if (e.key === "Escape") { setQuery(""); searchRef.current?.blur() }
            }}
            placeholder="Search…"
            title="Find a page, an order number, a customer or a product (press /)"
            aria-label="Search pages, orders, customers and products"
            className="w-full rounded-[9px] pl-7 pr-10 py-1.5 text-[13px] outline-none"
            style={{ background: "rgba(118,118,128,0.24)", border: "1px solid transparent", color: "var(--text)" }}
          />
          {!query && <kbd className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] px-1.5 rounded pointer-events-none" style={{ background: "rgba(255,255,255,0.07)", color: "var(--text-dim)", fontFamily: "inherit" }}>/</kbd>}
        </div>
        {searching && !query && <div className="text-[12px] px-1 pt-2" style={{ color: "var(--text-dim)" }}>Page, order number, customer or product</div>}
      </div>

      {/* Nav sections */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-2 space-y-1" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(255,255,255,0.1) transparent" }}>
        {terms.length > 0 && role !== undefined && !hitCount && !finding && !findError && (
          <div className="text-[12px] px-2.5 py-2" style={{ color: "var(--text-dim)" }}>
            {query.trim().length < 3 ? "Type at least 3 characters to find orders and products" : `No page, order or product for “${query.trim()}”`}
          </div>
        )}
        {visibleSections.map(({ section, items }) => {
          return (
            <div key={section.label || "bottom"}>
              {section.label && (
                <div
                  className="nav-text text-[11px] font-semibold px-2.5 mb-1 mt-4 select-none"
                  style={{ color: "var(--text-dim)" }}
                >
                  {section.label}
                </div>
              )}
              {items.map((item) => {
                  const active = pathname === item.href
                  const picked = terms.length > 0 && pageHits[pick] === item.href // arrow keys in the search
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      title={folded ? item.label : undefined}
                      onClick={() => { setMobileOpen(false); setQuery("") }}
                      className="nav-row flex items-center gap-2.5 px-2.5 py-[6px] rounded-[8px] text-[13px] transition-colors duration-150 mb-px relative overflow-hidden hover:bg-white/[0.05]"
                      style={{
                        // Active page: soft blue with a thin blue line on the left (was a solid blue block)
                        background: active ? "rgba(10,132,255,0.14)" : picked ? "rgba(255,255,255,0.08)" : undefined,
                        boxShadow: active ? "inset 2px 0 0 #0a84ff" : undefined,
                        borderRadius: active ? "0 8px 8px 0" : undefined,
                        color: active ? "#fff" : "rgba(235,235,245,0.78)",
                        fontWeight: active ? 500 : 400,
                      }}
                    >
                      <span style={{ opacity: active ? 1 : 0.7, color: active ? "#4da3ff" : "var(--accent)" }}>{item.icon}</span>
                      <span className="nav-text truncate">{item.label}</span>
                      {!item.badge && todoCounts[item.href] > 0 && (
                        <span
                          className="nav-dot shrink-0 w-1.5 h-1.5 rounded-full ml-auto"
                          title={`${todoCounts[item.href]} open to-do${todoCounts[item.href] === 1 ? "" : "s"}`}
                          aria-label={`${todoCounts[item.href]} open to-dos`}
                          style={{ background: active ? "rgba(255,255,255,0.75)" : "rgba(235,235,245,0.45)" }}
                        />
                      )}
                      {item.badge !== undefined && item.badge > 0 && (
                        <span
                          className="nav-dot ml-auto text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums"
                          style={{ background: "rgba(255,69,58,0.16)", color: "#ff6b61", border: "1px solid rgba(255,69,58,0.35)" }}
                        >
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  )
                })}
            </div>
          )
        })}

        {/* Orders and products for the same search. One short line each; details on hover. */}
        <div className="flex flex-col">
        {orderHits.length > 0 && (
          <div className={goodsFirst ? "order-2" : "order-1"}>
            <div className="text-[11px] font-semibold px-2.5 mb-1 mt-4" style={{ color: "var(--text-dim)" }}>{goodsFirst ? "Orders with it" : "Orders"}</div>
            {orderHits.map((o, i) => (
              <button key={`${o.store}${o.order}`} type="button" onClick={() => openOrder(o.order, o.store)}
                title={`${o.order} · ${storeLabel(o.store)}${o.customer ? ` · ${o.customer}` : ""} · ${new Date(o.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} · ${o.status}`}
                className="w-full text-left flex items-center gap-2 px-2.5 py-[6px] rounded-[8px] text-[13px] mb-px transition-colors hover:bg-white/[0.05]"
                style={{ background: pick === ordersAt + i ? "rgba(10,132,255,0.14)" : undefined, color: "var(--text)" }}>
                <span className="shrink-0 tabular-nums">{o.order}</span>
                <span className="truncate" style={{ color: "var(--text-muted)" }}>{o.customer || o.store}</span>
              </button>
            ))}
          </div>
        )}
        {productHits.length > 0 && (
          <div className={goodsFirst ? "order-1" : "order-2"}>
            <div className="text-[11px] font-semibold px-2.5 mb-1 mt-4" style={{ color: "var(--text-dim)" }}>Products in Shopify</div>
            {productHits.map((x, i) => (
              <a key={x.url} href={x.url} target="_blank" rel="noreferrer" title={`${x.title} · ${x.store} · ${x.live ? "live" : "not live"}`}
                className="flex items-center gap-2 px-2.5 py-[6px] rounded-[8px] text-[13px] mb-px transition-colors hover:bg-white/[0.05]"
                style={{ background: pick === productsAt + i ? "rgba(10,132,255,0.14)" : undefined, color: x.live ? "var(--text)" : "var(--text-muted)" }}>
                <span className="shrink-0 w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[x.store === "Lumé" ? "LUMEGLASSES" : x.store] || "var(--text-dim)" }} />
                <span className="truncate">{x.title}</span>
              </a>
            ))}
          </div>
        )}
        </div>
        {finding && <div className="text-[12px] px-2.5 py-2" style={{ color: "var(--text-dim)" }}>Looking in the stores…</div>}
        {findError && <div className="text-[12px] px-2.5 py-2" style={{ color: "var(--red)" }}>Couldn&apos;t search the stores: {findError}</div>}
        {found && found.failed.length > 0 && <div className="text-[12px] px-2.5 py-2" style={{ color: "var(--orange)" }}>Couldn&apos;t read products from {found.failed.join(", ")}</div>}

      </nav>

      <div className="mx-3 h-px" style={{ background: "rgba(255,255,255,0.06)" }} />

      {/* Footer — status + sync */}
      <div className="px-2.5 py-2.5 space-y-2 nav-text">
        {/* Store count + live badge */}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1.5">
            <div className="w-1.5 h-1.5 rounded-full" style={{ background: live ? "#30d158" : "rgba(255,255,255,0.2)" }} />
            <span className="text-[11.5px] font-semibold" style={{ color: "var(--text-muted)" }}>5 Stores</span>
          </div>
          {live && (
            <span
              className="text-[9.5px] font-medium px-1.5 py-0.5 rounded-full"
              style={{ background: "rgba(48,209,88,0.12)", color: "#30d158" }}
            >
              LIVE
            </span>
          )}
        </div>

        {/* Sync status card */}
        <div
          className="rounded-lg px-2.5 py-2 space-y-1.5"
          style={{
            background: "rgba(255,255,255,0.025)",
            border: "1px solid rgba(255,255,255,0.05)",
          }}
        >
          {/* One quiet line; the sources and times open on click. Something wrong with an automation always shows. */}
          <button type="button" onClick={() => setSyncOpen((o) => !o)} aria-expanded={syncOpen} title="When each source was last updated"
            className="w-full flex items-center gap-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: syncing ? "#64b5ff" : lastSync && now - lastSync > 90 * 60_000 ? "var(--orange)" : "#30d158" }} />
            <span className="truncate">
              {syncing ? "Updating…" : lastSync ? `Updated ${ago(now - lastSync)}` : "Updates"}
            </span>
            <svg className="ml-auto shrink-0" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ transform: syncOpen ? "rotate(180deg)" : undefined }}><polyline points="6 9 12 15 18 9" /></svg>
          </button>
          {syncOpen && (
            <>
              {lastRefresh && (
                <div className="flex items-center gap-1.5 text-[10.5px]" title={canSync ? "Last data update. Shopify, ads, COGS, sessions and GMC update every 10 minutes while the dashboard is open. When it is closed: every hour." : "Last data update. Data updates every hour."}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke={syncing ? "#64b5ff" : "var(--text-dim)"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={syncing ? "animate-spin" : ""}><polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" /></svg>
                  <span style={{ color: "var(--text-dim)" }}>
                    {syncing
                      ? "Syncing…"
                      : new Date(lastRefresh).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}
                  </span>
                </div>
              )}
              {live && lastRead && (
                <div className="flex items-center gap-1.5 text-[10.5px]" title="When this page last loaded its data. Open pages reload every 3 minutes and right after any save.">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                  <span style={{ color: "var(--text-dim)" }}>Page loaded {ago(now - lastRead)}</span>
                </div>
              )}
              {canSync && Object.keys(laneAt).length > 0 && (
                <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10.5px] pt-0.5" style={{ color: "var(--text-dim)" }} title="Last update per source. While the dashboard is open: Shopify every 3 min, Google Ads every 5 min, GMC every 10 min.">
                  {([["shopify", "Shop"], ["google", "Ads"], ["gmc", "GMC"]] as const)
                    .filter(([k]) => laneAt[k])
                    .map(([k, label]) => (
                      <span key={k} className="flex items-center gap-1">
                        <span className="w-1 h-1 rounded-full" style={{ background: "#30d158" }} />
                        {label} {ago(now - Date.parse(laneAt[k]))}
                      </span>
                    ))}
                </div>
              )}
            </>
          )}
          {canSync && autos && autos.some((a) => a.state !== "never") && (() => {
            const bad = autos.filter((a) => a.state === "failed" || a.state === "late")
            const at = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }) : "")
            const word = { ok: "OK", failed: "FAILED", late: "didn't run", running: "running now", never: "no run recorded yet" } as const
            const tip = autos.map((a) => `${a.label} (${a.when}): ${word[a.state]}${a.ran_at ? `, last run ${at(a.ran_at)}` : ""}${a.state === "failed" && a.error ? ` · ${a.error.slice(0, 120)}` : ""}`).join("\n")
            if (!bad.length && !syncOpen) return null // all fine: no extra line
            return (
              <Link href="/todos" title={tip} className="flex items-center gap-1 text-[10.5px] hover:underline" style={{ color: bad.length ? "#ff6961" : "var(--text-dim)" }}>
                <span className="w-1 h-1 rounded-full" style={{ background: bad.length ? "#ff6961" : "#30d158" }} />
                {bad.length ? `${bad.length} automation${bad.length === 1 ? "" : "s"} need${bad.length === 1 ? "s" : ""} a look` : `Automations OK (${autos.filter((a) => a.state !== "never").length} of ${autos.length} checked)`}
              </Link>
            )
          })()}
        </div>

        {/* Refresh button */}
        {(role === "owner" || role === "coach") && (
          <button
            onClick={refreshNow}
            disabled={refreshing}
            className="w-full flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors hover:bg-[rgba(10,132,255,0.25)] disabled:opacity-60"
            style={{ background: "rgba(10,132,255,0.12)", color: "#64b5ff", border: "1px solid rgba(10,132,255,0.2)" }}
            title="Get the newest Shopify, ads, COGS and sessions data now. Same as the hourly update."
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={refreshing ? "animate-spin" : ""}><polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" /></svg>
            {refreshing ? "Refreshing…" : "Refresh now"}
          </button>
        )}
        {refreshMsg && <div className="text-[10.5px] px-1" style={{ color: refreshMsg.ok ? "var(--green)" : "var(--red)" }}>{refreshMsg.text}</div>}

        {/* Log out */}
        <form action="/api/auth/logout" method="post">
          <button
            type="submit"
            className="w-full flex items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium transition-colors hover:bg-[rgba(255,69,58,0.1)]"
            style={{ color: "var(--text-dim)" }}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
            Log out
          </button>
        </form>
      </div>
    </aside>
    </>
  )
}
