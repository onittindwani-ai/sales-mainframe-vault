import type { Metadata } from "next";
import "./globals.css";
import { BUSINESS_NAME } from "@/lib/branding";
import { Nav } from "@/components/nav";
import { QueryProvider } from "@/components/query-provider";

export const metadata: Metadata = {
  title: `${BUSINESS_NAME} MQL Admin`,
  description: "Outreach system admin panel",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <QueryProvider>
          <div className="flex min-h-screen">
            <Nav />
            <main className="flex-1 overflow-auto">
              {children}
            </main>
          </div>
        </QueryProvider>
      </body>
    </html>
  );
}
