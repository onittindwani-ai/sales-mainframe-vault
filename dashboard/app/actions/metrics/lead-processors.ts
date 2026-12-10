
import { safeNumber, calculateRate, formatLocationName } from "@/lib/metrics-utils"

export function processLeadData(leads: any[], startDate: string, endDate: string) {
    const cityStats = new Map<string, { totalCalls: number, totalEmails: number, totalSms: number, totalAppointments: number, performanceScore: number }>()
    const industryStats = new Map<string, number>()
    const icpStats = new Map<string, { appointments: number, performanceScore: number, emailSent: number, emailAppointments: number, callsMade: number, callAppointments: number, smsSent: number, smsAppointments: number }>()

    const start = new Date(startDate)
    const end = new Date(endDate)
    start.setHours(0, 0, 0, 0)
    end.setHours(23, 59, 59, 999)

    leads.forEach((lead) => {
        const leadDate = new Date(lead.created_at_date || lead.updated_at_date || lead.created_at)
        if (isNaN(leadDate.getTime())) return

        // Date range check
        if (leadDate < start || leadDate > end) return

        // Industry stats
        if (lead.industry) {
            const isAppointment = ['booked', 'appointment booked', 'scheduled', 'qualified'].includes(lead.status?.toLowerCase())
            industryStats.set(lead.industry, (industryStats.get(lead.industry) || 0) + (isAppointment ? 1 : 0))
        }

        // City stats
        const location = [lead.city, lead.state, lead.country].filter(Boolean).join(", ")
        if (location) {
            const stats = cityStats.get(location) || { totalCalls: 0, totalEmails: 0, totalSms: 0, totalAppointments: 0, performanceScore: 0 }
            if (lead.called_or_not === true) stats.totalCalls += 1
            if (lead.email_sent === true) stats.totalEmails += 1
            if (lead.messaged_or_not === true) stats.totalSms += 1

            const isAppointment = ['booked', 'appointment booked', 'scheduled', 'qualified'].includes(lead.status?.toLowerCase())
            if (isAppointment) {
                stats.totalAppointments += 1
                stats.performanceScore += 2
            }
            if (lead.called_or_not === true || lead.email_sent === true || lead.messaged_or_not === true) {
                stats.performanceScore += 1
            }
            cityStats.set(location, stats)
        }

        // ICP stats
        if (lead.major_icp_type) {
            const type = lead.major_icp_type.trim()
            const stats = icpStats.get(type) || { appointments: 0, performanceScore: 0, emailSent: 0, emailAppointments: 0, callsMade: 0, callAppointments: 0, smsSent: 0, smsAppointments: 0 }

            const isAppointment = ['booked', 'appointment booked'].includes(lead.status?.toLowerCase())
            if (isAppointment) stats.appointments += 1

            if (lead.email_sent === true) {
                stats.emailSent += 1
                if (isAppointment) stats.emailAppointments += 1
            }
            if (lead.called_or_not === true) {
                stats.callsMade += 1
                if (isAppointment) stats.callAppointments += 1
            }
            if (lead.messaged_or_not === true) {
                stats.smsSent += 1
                if (isAppointment) stats.smsAppointments += 1
            }

            let score = 0
            if (lead.called_or_not === true) score += 1
            if (lead.email_sent === true) score += 1
            if (lead.messaged_or_not === true) score += 1
            if (isAppointment) score += 3
            stats.performanceScore += score

            icpStats.set(type, stats)
        }
    })

    const topCities = Array.from(cityStats.entries())
        .map(([name, data]) => ({ name: formatLocationName(name), appointments: data.performanceScore }))
        .sort((a, b) => b.appointments - a.appointments)
        .slice(0, 5)

    const topIndustries = Array.from(industryStats.entries())
        .map(([name, appointments]) => ({ name, appointments }))
        .sort((a, b) => b.appointments - a.appointments)
        .slice(0, 5)

    const topICPs = Array.from(icpStats.entries())
        .map(([name, data]) => ({
            name,
            appointments: data.appointments,
            performanceScore: data.performanceScore,
            emailAppointmentRate: calculateRate(data.emailAppointments, data.emailSent),
            callAppointmentRate: calculateRate(data.callAppointments, data.callsMade),
            smsAppointmentRate: calculateRate(data.smsAppointments, data.smsSent)
        }))
        .sort((a, b) => b.performanceScore - a.performanceScore)

    const icpPerformanceData = Array.from(cityStats.entries()).flatMap(([location, data]) => {
        // This is technically a slight simplification compared to the original map-of-maps, 
        // but the original was mostly returning the same score.
        return {
            city: formatLocationName(location),
            icpType: "All",
            performanceScore: data.performanceScore,
            appointments: data.totalAppointments,
            totalLeads: data.totalCalls + data.totalEmails + data.totalSms
        }
    })

    return { topCities, topIndustries, topICPs, icpPerformanceData }
}
