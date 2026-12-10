
import { safeNumber, calculateRate, formatLocationName } from "@/lib/metrics-utils"

export function processCallMetrics(data: any[]) {
    let totalCallsMade = 0
    let totalCallsPickedUp = 0
    let totalAppointmentsBooked = 0
    let totalVoicemails = 0

    data.forEach((row) => {
        totalCallsMade += safeNumber(row.calls_sent)
        totalCallsPickedUp += safeNumber(row.calls_picked_up)
        totalAppointmentsBooked += safeNumber(row.appointments_booked)
        totalVoicemails += safeNumber(row.voicemails)
    })

    return {
        totalCallsMade,
        totalCallsPickedUp,
        totalAppointmentsBooked,
        pickupRate: calculateRate(totalCallsPickedUp, totalCallsMade),
        appointmentBookingRate: calculateRate(totalAppointmentsBooked, totalCallsMade),
        conversionRate: calculateRate(totalAppointmentsBooked, totalCallsPickedUp)
    }
}

export function processEmailMetrics(data: any[]) {
    let emailsSent = 0
    let opened = 0
    let replied = 0
    let appointmentsBookedEmails = 0
    let totalClicksCount = 0
    let emailsBounced = 0
    let unsubscribedCount = 0
    let emailMeetingsBooked = 0

    data.forEach((row) => {
        emailsSent += safeNumber(row.emails_sent)
        opened += safeNumber(row.opened)
        replied += safeNumber(row.replied)
        appointmentsBookedEmails += safeNumber(row.appointments_booked)
        totalClicksCount += safeNumber(row.total_clicks_count)
        emailsBounced += safeNumber(row.emails_bounced)
        unsubscribedCount += safeNumber(row.unsubscribed_count)
        emailMeetingsBooked += safeNumber(row.email_meetings_booked)
    })

    return {
        emailsSent,
        opened,
        replied,
        appointmentsBookedEmails,
        totalClicksCount,
        emailsBounced,
        unsubscribedCount,
        emailMeetingsBooked,
        positiveResponseRate: calculateRate(replied, emailsSent),
        clickThroughRate: calculateRate(totalClicksCount, emailsSent),
        bouncedRate: calculateRate(emailsBounced, emailsSent),
        unsubscribedRate: calculateRate(unsubscribedCount, emailsSent),
        linkClickedRate: calculateRate(totalClicksCount, emailsSent)
    }
}

export function processSmsMetrics(data: any[]) {
    let smsSent = 0
    let smsAppointmentsBooked = 0
    let smsMessagesRepliedTo = 0

    data.forEach((row) => {
        smsSent += safeNumber(row.messages_sent)
        smsAppointmentsBooked += safeNumber(row.appointments_booked)
        smsMessagesRepliedTo += safeNumber(row.messages_replied_to)
    })

    return {
        smsSent,
        smsAppointmentsBooked,
        smsMessagesRepliedTo,
        smsDeliveryRate: smsSent > 0 ? 100 : 0, // Mocked delivery rate as per original code
        smsAppointmentRate: calculateRate(smsAppointmentsBooked, smsSent),
        smsPerformanceScore: smsSent + (smsAppointmentsBooked * 2)
    }
}

export function calculateOverallResponseRate(callPickupRate: number, emailReplyRate: number, smsReplyRate: number, callsSent: number, emailsSent: number, smsSent: number): number {
    let activeRates = []

    if (callsSent > 0) activeRates.push(callPickupRate)
    if (emailsSent > 0) activeRates.push(emailReplyRate)
    if (smsSent > 0) activeRates.push(smsReplyRate)

    if (activeRates.length === 0) return 0

    const sum = activeRates.reduce((acc, rate) => acc + rate, 0)
    return sum / activeRates.length
}
