import type { Metadata } from "next";
import "./globals.css";
import { BUSINESS_NAME } from "./branding";

export const metadata: Metadata = {
  title: `${BUSINESS_NAME} — AI Caller`,
  description: `WebRTC testing interface for the ${BUSINESS_NAME} AI sales agent`,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
