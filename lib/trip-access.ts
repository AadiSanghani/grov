import 'server-only'
import type { createServerSupabaseClient } from '@/ssr/client'

export function toNumericTripId(tripId: string | number): number {
  const numeric = typeof tripId === 'number' ? tripId : Number(tripId)
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw new Error('Invalid trip id')
  }
  return numeric
}

export async function ensureTripOwnership(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  tripId: number
): Promise<void> {
  const { data, error } = await supabase
    .from('trips')
    .select('id')
    .eq('id', tripId)
    .eq('user_id', userId)
    .single()

  if (error || !data) {
    throw new Error('Trip not found')
  }
}
