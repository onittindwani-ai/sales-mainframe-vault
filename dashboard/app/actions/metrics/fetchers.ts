
const SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || ""
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_API_KEY || ""

async function supabaseFetch(table: string, query: string = "") {
    const url = `${SUPABASE_URL}/rest/v1/${table}?${query}`
    const response = await fetch(url, {
        headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
        },
    })

    if (!response.ok) {
        throw new Error(`Failed to fetch ${table}: ${response.statusText}`)
    }

    return response.json()
}

export async function fetchCallAnalytics(dateQuery: string) {
    return supabaseFetch('call_analytics', `select=*${dateQuery}`)
}

export async function fetchEmailAnalytics(dateQuery: string) {
    return supabaseFetch('email_analytics', `select=*${dateQuery}`)
}

export async function fetchSmsAnalytics(dateQuery: string) {
    return supabaseFetch('sms_analytics', `select=*${dateQuery}`)
}

export async function fetchLeads(dateQuery: string) {
    return supabaseFetch('leads', `select=*${dateQuery}`)
}
