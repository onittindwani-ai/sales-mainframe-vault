"use client"

import * as React from "react"
import { useRouter, useSearchParams, usePathname } from "next/navigation"
import { DateRange } from "react-day-picker"
import { DatePickerWithRange } from "@/components/ui/date-range-picker"

function toLocalDateString(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function DashboardDatePickerContent() {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const fromParam = searchParams.get("from")
  const toParam = searchParams.get("to")

  const [date, setDate] = React.useState<DateRange | undefined>(() => {
    if (fromParam && toParam) {
      return {
        from: new Date(fromParam + "T12:00:00"),
        to: new Date(toParam + "T12:00:00"),
      }
    }
    const today = new Date()
    const thirtyDaysAgo = new Date(today)
    thirtyDaysAgo.setDate(today.getDate() - 30)
    return { from: thirtyDaysAgo, to: today }
  })

  // Sync date state from URL when searchParams change
  React.useEffect(() => {
    if (fromParam && toParam) {
      const from = new Date(fromParam + "T12:00:00")
      const to = new Date(toParam + "T12:00:00")
      if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime())) {
        setDate({ from, to })
      }
    }
  }, [fromParam, toParam])

  // When user selects a new range: update URL with from/to, then refresh so server fetches new data
  React.useEffect(() => {
    if (!date?.from || !date?.to) return
    const fromStr = toLocalDateString(date.from)
    const toStr = toLocalDateString(date.to)
    if (fromParam === fromStr && toParam === toStr) return
    const params = new URLSearchParams()
    params.set("from", fromStr)
    params.set("to", toStr)
    const url = `${pathname}?${params.toString()}`
    router.push(url)
    router.refresh()
  }, [date?.from?.getTime(), date?.to?.getTime(), pathname, router, fromParam, toParam])

  return (
    <div className="flex items-center gap-2">
      <DatePickerWithRange date={date} setDate={setDate} />
    </div>
  )
}

export function DashboardDatePicker() {
  return (
    <React.Suspense fallback={<div className="h-10 w-[300px] animate-pulse bg-muted rounded-md" />}>
      <DashboardDatePickerContent />
    </React.Suspense>
  )
}
