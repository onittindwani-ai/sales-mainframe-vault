
export interface DashboardMetrics {
    // Top metrics
    totalCampaigns: number
    activeChannels: number
    prospectsContacted: number
    responseRate: number

    // Calling Metrics
    totalCallsMade: number
    totalCallsPickedUp: number
    totalAppointmentsBooked: number
    pickupRate: number
    appointmentBookingRate: number
    conversionRate: number

    // Email analytics
    emailsSent: number
    opened: number
    replied: number
    appointmentsBookedEmails: number
    positiveResponseRate: number
    clickThroughRate: number

    // New email_analytics table columns
    totalClicksCount: number
    emailsBounced: number
    unsubscribedCount: number
    emailMeetingsBooked: number

    // Additional email metrics
    bouncedCount: number
    bouncedRate: number
    unsubscribedRate: number
    linkClickedRate: number

    // SMS analytics
    smsSent: number
    smsAppointmentsBooked: number
    smsMessagesRepliedTo: number
    smsDeliveryRate: number
    smsAppointmentRate: number
    smsPerformanceScore: number

    // Regional and Industry Data
    topCities: Array<{ name: string; appointments: number }>
    topIndustries: Array<{ name: string; appointments: number }>
    topICPs: Array<{
        name: string;
        appointments: number;
        performanceScore: number;
        emailAppointmentRate: number;
        callAppointmentRate: number;
        smsAppointmentRate: number;
    }>
    topSubICPs: Array<{
        name: string;
        appointments: number;
        performanceScore: number;
        emailAppointmentRate: number;
        callAppointmentRate: number;
        smsAppointmentRate: number;
    }>
    regionWiseData: Array<{
        name: string;
        callPickup: number;
        emailOpen: number;
        emailReply: number;
        smsSent: number
    }>

    // ICP Performance Data
    icpPerformanceData: Array<{
        city: string;
        icpType: string;
        performanceScore: number;
        appointments: number;
        totalLeads: number;
    }>

    // Real ICP Performance by Channels Data
    realICPPerformanceData: Array<{
        date: string;
        fullDate: string;
        [key: string]: any;
    }>

    // Major ICP Performance by Channel Data
    majorICPPerformanceByChannel: Array<{
        date: string;
        fullDate: string;
        [key: string]: any;
    }>
}
