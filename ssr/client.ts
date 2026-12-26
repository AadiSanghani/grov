import { auth } from '@clerk/nextjs/server'
import { createClient } from '@supabase/supabase-js'

export async function requireUserId() {
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')
  return userId
}

export function createServerSupabaseClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_KEY!,
    {
      async accessToken() {
        const token = await (await auth()).getToken()
        return token
      },
    },
  )
}