import { db } from '@/lib/db'

/**
 * Notification Channel Preference Helper
 * 
 * Reads NotificationChannelPreference (normalized per-channel rows).
 * Missing row → default enabled (true).
 * Used by all backend notification creators to enforce channel toggles.
 */

const VALID_CHANNELS = [
  'sales',
  'lowStock', 
  'overduePayments',
  'gradeChanges',
  'backups',
  'followUps'
] as const

export type ChannelKey = typeof VALID_CHANNELS[number]

/**
 * Check if a notification channel is enabled for a business.
 * @param businessId - The business ID
 * @param channel - The channel key (sales, lowStock, overduePayments, gradeChanges, backups, followUps)
 * @returns true if enabled (or no preference row exists = default enabled)
 */
export async function isNotificationChannelEnabled(
  businessId: string,
  channel: ChannelKey
): Promise<boolean> {
  const pref = await db.notificationChannelPreference.findUnique({
    where: { businessId_key: { businessId, key: channel } },
    select: { enabled: true },
  })
  return pref ? pref.enabled : true
}

/**
 * Batch load channel preferences for multiple businesses.
 * Returns a Map for O(1) lookups.
 */
export async function loadChannelPrefs(
  businessIds: string[],
  channel: ChannelKey
): Promise<Map<string, boolean>> {
  if (businessIds.length === 0) return new Map()
  const prefs = await db.notificationChannelPreference.findMany({
    where: { businessId: { in: businessIds }, key: channel },
    select: { businessId: true, enabled: true },
  })
  const map = new Map<string, boolean>()
  for (const p of prefs) {
    map.set(p.businessId, p.enabled)
  }
  return map
}

/**
 * Check if a channel is enabled using a pre-loaded prefs map.
 * Falls back to default (true) if no entry.
 */
export function isChannelEnabledFromMap(
  businessId: string,
  prefsMap: Map<string, boolean>
): boolean {
  return prefsMap.get(businessId) ?? true
}

export function getValidChannels(): readonly ChannelKey[] {
  return VALID_CHANNELS
}