"use client"

import * as React from "react"
import { format } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"
import { DateRange } from "react-day-picker"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"

interface DatePickerWithRangeProps {
  className?: string
  date: DateRange | undefined
  setDate: (date: DateRange | undefined) => void
}

export function DatePickerWithRange({
  className,
  date,
  setDate,
}: DatePickerWithRangeProps) {
  const [open, setOpen] = React.useState(false)
  const [pendingRange, setPendingRange] = React.useState<DateRange | undefined>(date)

  React.useEffect(() => {
    setPendingRange(date)
  }, [date])

  React.useEffect(() => {
    if (open) setPendingRange(date)
  }, [open, date])

  function applyPreset(days: number) {
    const end = new Date()
    const start = new Date()
    start.setDate(end.getDate() - days + 1)
    setPendingRange({ from: start, to: end })
  }

  function handleApply() {
    if (pendingRange?.from) {
      const to = pendingRange.to ?? pendingRange.from
      setDate({ from: pendingRange.from, to })
      setOpen(false)
    }
  }

  function handleSelect(next: DateRange | undefined) {
    if (!next?.from) {
      setPendingRange(undefined)
      return
    }
    const to = next.to ?? next.from
    const fromTime = next.from.getTime()
    const toTime = to.getTime()
    const start = fromTime <= toTime ? next.from : to
    const end = fromTime <= toTime ? to : next.from
    setPendingRange({ from: start, to: end })
  }

  const displayRange = React.useMemo(() => {
    if (!pendingRange?.from) return undefined
    const to = pendingRange.to ?? pendingRange.from
    const fromTime = pendingRange.from.getTime()
    const toTime = to.getTime()
    const start = fromTime <= toTime ? pendingRange.from : to
    const end = fromTime <= toTime ? to : pendingRange.from
    return { from: start, to: end }
  }, [pendingRange])

  return (
    <div className={cn("grid gap-2", className)}>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button
            id="date"
            variant="outline"
            type="button"
            className={cn(
              "inline-flex h-9 min-w-[240px] items-center justify-start rounded-full border-slate-200 bg-white px-3 text-left text-sm font-normal shadow-sm hover:bg-slate-50",
              "!rounded-full",
              date?.from ? "text-slate-900" : "text-muted-foreground"
            )}
          >
            <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
            {date?.from ? (
              date.to ? (
                <>
                  {format(date.from, "LLL dd, y")} – {format(date.to, "LLL dd, y")}
                </>
              ) : (
                format(date.from, "LLL dd, y")
              )
            ) : (
              <span>Pick a date range</span>
            )}
          </Button>
        </DialogTrigger>
        <DialogContent
          className="fixed left-[50%] top-[50%] z-[100] max-h-[90vh] w-auto min-w-[520px] max-w-[580px] translate-x-[-50%] translate-y-[-50%] overflow-y-auto rounded-xl border border-slate-200 bg-background p-6 pt-8 shadow-xl sm:rounded-xl"
        >
          <DialogTitle className="sr-only">Pick date range</DialogTitle>
          <div className="mb-4 mt-1 flex items-center justify-between gap-3">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 shrink-0">
              Date range
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-md border-slate-200 px-2 text-[11px] font-medium"
                onClick={() => applyPreset(7)}
              >
                Last 7 days
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-md border-slate-200 px-2 text-[11px] font-medium"
                onClick={() => applyPreset(30)}
              >
                Last 30 days
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-md border-slate-200 px-2 text-[11px] font-medium"
                onClick={() => applyPreset(90)}
              >
                Last 90 days
              </Button>
            </div>
          </div>
          <Calendar
            mode="range"
            defaultMonth={displayRange?.from ?? date?.from ?? new Date()}
            selected={displayRange}
            onSelect={handleSelect}
            numberOfMonths={2}
            className="rounded-xl border-0 p-0 [&_.rdp]:text-xs [&_.rdp-month]:min-w-[240px]"
            classNames={{
              months: "flex flex-row gap-6",
              month: "space-y-3",
              month_caption: "flex justify-center pt-0.5 relative items-center",
              caption_label: "text-xs font-medium text-slate-900",
              nav: "space-x-0.5 flex items-center",
              weekdays: "grid grid-cols-7 gap-0",
              weekday:
                "w-9 h-8 flex items-center justify-center text-center text-[11px] font-medium text-slate-500",
              week: "grid grid-cols-7 gap-0 mt-1.5 w-full",
              day: "h-9 w-9 flex items-center justify-center p-0 text-center text-sm",
              day_button:
                "h-9 w-9 w-full p-0 font-normal rounded-md hover:bg-slate-100 focus:bg-slate-100 aria-selected:opacity-100 flex items-center justify-center",
              selected:
                "!bg-slate-900 !text-white hover:!bg-slate-900 hover:!text-white focus:!bg-slate-900 focus:!text-white",
              range_start: "!bg-slate-900 !text-white rounded-l-md hover:!bg-slate-900 hover:!text-white",
              range_end: "!bg-slate-900 !text-white rounded-r-md hover:!bg-slate-900 hover:!text-white",
              range_middle:
                "!bg-slate-100 !text-slate-900 hover:!bg-slate-100 hover:!text-slate-900 aria-selected:!bg-slate-100 aria-selected:!text-slate-900",
              today: "bg-slate-100 text-slate-900 font-medium",
              outside: "text-slate-400 aria-selected:!bg-slate-100 aria-selected:!text-slate-500",
            }}
          />
          <div className="mt-3 flex justify-end border-t border-slate-100 pt-2.5">
            <Button
              type="button"
              size="sm"
              className="h-8 min-w-[100px] shrink-0 rounded-lg bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 hover:text-white disabled:opacity-50"
              onClick={handleApply}
              disabled={!pendingRange?.from}
            >
              Apply filters
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
