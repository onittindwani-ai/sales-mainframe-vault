"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { useTheme } from "@/components/theme-provider"
import Image from "next/image"

export function Logo({ className }: { className?: string }) {
  const { theme } = useTheme()
  
  const logoSrc = theme === "dark" 
    ? "https://assets.example.com/logo-dark.png"
    : "https://assets.example.com/logo-light.png"

  return (
    <div className={cn("flex items-center justify-center", className)}>
      <Image
        src={logoSrc}
        alt="{BUSINESS_NAME} Logo"
        width={288}
        height={288}
        className="h-72 w-72 object-contain"
        unoptimized
        priority
      />
    </div>
  )
}

