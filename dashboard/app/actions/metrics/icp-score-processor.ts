
import { calculateRate } from "@/lib/metrics-utils"

export function processRealICPPerformance(leads: any[], start: Date, end: Date) {
    const dailyICPData = new Map<string, Map<string, { totalActivities: number, totalAppointments: number }>>()

    leads.forEach(lead => {
        const leadDate = new Date(lead.created_at_date || lead.updated_at_date || lead.created_at)
        if (isNaN(leadDate.getTime()) || leadDate < start || leadDate > end) return

        const dateStr = leadDate.toISOString().split('T')[0]
        const icpType = lead.major_icp_type || 'Unknown ICP'

        if (!dailyICPData.has(dateStr)) dailyICPData.set(dateStr, new Map())
        const dateMap = dailyICPData.get(dateStr)!

        if (!dateMap.has(icpType)) {
            dateMap.set(icpType, { totalActivities: 0, totalAppointments: 0 })
        }

        const stats = dateMap.get(icpType)!
        const isAppt = ['booked', 'appointment booked'].includes(lead.status?.toLowerCase())

        if (lead.email_sent === true) stats.totalActivities++
        if (lead.called_or_not === true) stats.totalActivities++
        if (lead.messaged_or_not === true) stats.totalActivities++
        if (isAppt) stats.totalAppointments++
    })

    const icpTypes = Array.from(new Set(Array.from(dailyICPData.values()).flatMap(m => Array.from(m.keys()))))
    const chartData = []
    const currentDate = new Date(start)
    const daysDiff = Math.ceil((end.getTime() - start.getTime()) / 86400000)
    const interval = daysDiff > 30 ? Math.ceil(daysDiff / 15) : 1

    while (currentDate <= end) {
        const dateStr = currentDate.toISOString().split('T')[0]
        const point: any = {
            date: currentDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            fullDate: dateStr
        }

        icpTypes.forEach(icpType => {
            const safeName = icpType.replace(/[^a-zA-Z0-9]/g, '')
            const stats = dailyICPData.get(dateStr)?.get(icpType)
            point[`${safeName}Score`] = stats ? calculateRate(stats.totalAppointments, stats.totalActivities) : 0
        })

        chartData.push(point)
        currentDate.setDate(currentDate.getDate() + interval)
    }

    return chartData
}
