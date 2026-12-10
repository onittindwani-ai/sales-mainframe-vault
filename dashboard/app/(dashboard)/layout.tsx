"use client"

import React, { useState } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar"
import { AIChatbotModal } from "@/components/ai-chatbot-modal"

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const [aiChatOpen, setAIChatOpen] = useState(false)

  return (
    <SidebarProvider>
      <AppSidebar onOpenAIChat={() => setAIChatOpen(true)} />
      <SidebarInset>
        {children}
      </SidebarInset>
      <AIChatbotModal open={aiChatOpen} onOpenChange={setAIChatOpen} />
    </SidebarProvider>
  )
}
