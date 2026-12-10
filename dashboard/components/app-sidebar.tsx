"use client"

import Link from "next/link"
import Image from "next/image"
import { usePathname } from "next/navigation"
import {
  Home,
  BarChart3,
  TrendingUp,
  MessageCircle,
  Megaphone,
  Sparkles,
} from "lucide-react"
import { UserButton, useUser } from "@clerk/nextjs"
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar"

const NAV_ITEMS = [
  { title: "Dashboard", url: "/dashboard", icon: Home },
  { title: "Conversations", url: "/conversations", icon: MessageCircle },
  { title: "Sales Pipeline", url: "/sales-pipeline", icon: TrendingUp },
  { title: "Analytics", url: "/analytics", icon: BarChart3 },
  { title: "Campaigns", url: "/campaigns", icon: Megaphone },
] as const

interface AppSidebarProps {
  onOpenAIChat?: () => void
}

export function AppSidebar({ onOpenAIChat }: AppSidebarProps) {
  const pathname = usePathname()
  const { user } = useUser()
  const displayName =
    [user?.firstName, user?.lastName].filter(Boolean).join(" ") ||
    user?.fullName ||
    user?.primaryEmailAddress?.emailAddress ||
    "Account"

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader>
        <div className="flex items-center gap-3 px-2 py-4">
          <div className="flex h-9 w-auto items-center justify-center rounded-xl bg-white shadow-sm shrink-0 -ml-0.5">
            <Image
              src="/logo.png"
              alt="{BUSINESS_NAME}"
              width={72}
              height={24}
              className="h-auto w-auto max-h-7 max-w-[72px] object-contain shrink-0"
              onError={(e) => {
                ;(e.target as HTMLImageElement).style.display = "none"
              }}
            />
          </div>
          <div className="flex flex-col group-data-[collapsible=icon]:hidden">
            <span className="text-sm font-semibold leading-none">{"{BUSINESS_NAME}"}</span>
            <span className="text-[11px] text-slate-500 leading-none mt-1">
              Outreach Dashboard
            </span>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <nav className="mt-2 px-2 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active =
              pathname === item.url || pathname.startsWith(item.url + "/")

            return (
              <Link
                key={item.url}
                href={item.url}
                className={[
                  "group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:bg-white/60 hover:text-slate-900",
                ].join(" ")}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate group-data-[collapsible=icon]:hidden">{item.title}</span>
              </Link>
            )
          })}
        </nav>
      </SidebarContent>

      <SidebarFooter>
        {onOpenAIChat && (
          <button
            type="button"
            onClick={onOpenAIChat}
            className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-white/60 hover:text-slate-900"
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            <span className="truncate group-data-[collapsible=icon]:hidden">AI Assistant</span>
          </button>
        )}
        <div className="px-2 py-2 pr-6 flex justify-start">
          <UserButton
            afterSignOutUrl="/sign-in"
            showName={true}
            userProfileProps={{ apiKeysProps: { hide: true } }}
            appearance={{
              elements: {
                rootBox: "w-auto max-w-[calc(100%-8px)]",
                userButtonTrigger: "group/user flex items-center gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-white/60 focus:outline-none",
                userButtonBox: "flex items-center gap-3 w-full",
                userButtonAvatarBox: "h-8 w-8 shrink-0 order-first",
                userButtonOuterIdentifier: "truncate text-sm font-medium text-slate-600 group-data-[collapsible=icon]:hidden text-left order-last",
              },
            }}
          />
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}
