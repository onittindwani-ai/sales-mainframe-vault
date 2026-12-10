
import { calculateRate } from "@/lib/metrics-utils"

export function processMajorICPTimeSeries(leads: any[], start: Date, end: Date) {
    const dailyData = new Map<string, Map<string, any>>()

    const icpTypes = ["Segment A", "Segment B"]
    const channels = ["email", "call", "sms"]

    leads.forEach(lead => {
        const leadDate = new Date(lead.created_at_date || lead.updated_at_date || lead.created_at)
        if (isNaN(leadDate.getTime())) return
        if (leadDate < start || leadDate > end) return

        const dateStr = leadDate.toISOString().split('T')[0]
        const icpType = lead.major_icp_type
        if (!icpType || !icpTypes.includes(icpType)) return

        if (!dailyData.has(dateStr)) dailyData.set(dateStr, new Map())
        const dateMap = dailyData.get(dateStr)!

        if (!dateMap.has(icpType)) {
            dateMap.set(icpType, {
                email: { sent: 0, appt: 0 },
                call: { sent: 0, appt: 0 },
                sms: { sent: 0, appt: 0 }
            })
        }

        const stats = dateMap.get(icpType)!
        const isAppt = ['booked', 'appointment booked'].includes(lead.status?.toLowerCase())

        if (lead.email_sent === true) {
            stats.email.sent++
            if (isAppt) stats.email.appt++
        }
        if (lead.called_or_not === true) {
            stats.call.sent++
            if (isAppt) stats.call.appt++
        }
        if (lead.messaged_or_not === true) {
            stats.sms.sent++
            if (isAppt) stats.sms.appt++
        }
    })

    // Generate chart data points
    const chartData = []
    const currentDate = new Date(start)
    const daysDiff = Math.ceil((end.getTime() - start.getTime()) / (86400000))
    let interval = daysDiff > 30 ? Math.ceil(daysDiff / 15) : 1

    while (currentDate <= end) {
        const dateStr = currentDate.toISOString().split('T')[0]
        const point: any = {
            date: currentDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            fullDate: dateStr
        }

        icpTypes.forEach(icpType => {
            const safeICP = icpType.replace(/[^a-zA-Z0-9]/g, '')
            const dateMap = dailyData.get(dateStr)
            const stats = dateMap?.get(icpType)

            channels.forEach(channel => {
                const key = `${safeICP}${channel.charAt(0).toUpperCase() + channel.slice(1)}Score`
                point[key] = stats ? calculateRate(stats[channel].appt, stats[channel].sent) : 0
            })
        })

        chartData.push(point)
        currentDate.setDate(currentDate.getDate() + interval)
    }

    return chartData
}
