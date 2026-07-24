import type { Metadata } from "next"
import "./globals.css"

export const metadata: Metadata = {
  title: "SupportPilot — Autonomous Customer Support Agent",
  description:
    "KB vector search, deterministic confidence gating, and a human escalation queue — an AI support agent that knows when to stop.",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
