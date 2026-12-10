import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.SUPABASE_PROJECT_URL || ''
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_API_KEY || ''

if (!supabaseUrl || !supabaseKey) {
  console.warn('Supabase URL or Key is missing in environment variables')
}

export const supabase = createClient(supabaseUrl, supabaseKey)
