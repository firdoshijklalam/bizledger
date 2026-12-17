'use client'

import { useAppStore } from '@/store/app-store'
import { useI18n } from '@/store/i18n-store'
import { useNotificationStore } from '@/store/notification-store'
import { useNotifications, type DbNotification } from '@/hooks/use-notifications'
import { useFetch } from '@/hooks/use-fetch'
import type { Party } from '@/lib/types'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Bell, AlertTriangle, AlertCircle, MessageSquare, CheckCircle2, TrendingUp,
  X, Settings, Megaphone, Store, FolderOpen, CheckCheck, Loader2, ShoppingBag,
  ListTodo, Clock,
} from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { ShareSheet } from '@/components/shared/share-sheet'
import { LoadingState, ErrorState } from '@/components/shared/states'
import { IOSCard } from '@/components/ui/card'
import { toast } from 'sonner'
import { useState, useMemo, useRef, useCallback } from 'react'
import { timeAgo, formatCurrency } from '@/lib/utils'
import { paymentReminderMessage } from '@/lib/message-templates'

// §TYPE-META: Maps DB notification `type` string to icon + color.
// The DB type field is a free-form string (default "system"). This map covers
// known types; unknown types fall back to a generic Bell icon.
const TYPE_META: Record<string, { icon: any; color: string; bg: string }> = {
  sale: { icon: ShoppingBag, color: 'text-emerald-600', bg: 'bg-emerald-100 dark:bg-emerald-900/30' },
  overdue: { icon: AlertCircle, color: 'text-red-600', bg: 'bg-red-100 dark:bg-red-900/30' },
  'low-stock': { icon: AlertTriangle, color: 'text-orange-600', bg: 'bg-orange-100 dark:bg-orange-900/30' },
  low_stock: { icon: AlertTriangle, color: 'text-orange-600', bg: 'bg-orange-100 dark:bg-orange-900/30' },
  promise: { icon: MessageSquare, color: 'text-violet-600', bg: 'bg-violet-100 dark:bg-violet-900/30' },
  backup: { icon: CheckCircle2, color: 'text-emerald-600', bg: 'bg-emerald-100 dark:bg-emerald-900/30' },
  defaulter: { icon: AlertCircle, color: 'text-red-600', bg: 'bg-red-100 dark:bg-red-900/30' },
  grade: { icon: TrendingUp, color: 'text-purple-600', bg: 'bg-purple-100 dark:bg-purple-900/30' },
  'custom-price': { icon: TrendingUp, color: 'text-teal-600', bg: 'bg-teal-100 dark:bg-teal-900/30' },
  followup_due_soon: { icon: Clock, color: 'text-amber-600', bg: 'bg-amber-100 dark:bg-amber-900/30' },
  followup_overdue: { icon: AlertCircle, color: 'text-red-600', bg: 'bg-red-100 dark:bg-red-900/30' },
  system: { icon: Bell, color: 'text-muted-foreground', bg: 'bg-muted' },
}

const FALLBACK_META = { icon: Bell, color: 'text-muted-foreground', bg: 'bg-muted' }

// PRD Part 27 §3: Channel toggle labels — localized (en/bn/hi) via i18n keys
const CHANNEL_LABELS = [
  { key: 'sales' as const, labelKey: 'notif.ch.sales' },
  { key: 'lowStock' as const, labelKey: 'notif.ch.lowStock' },
  { key: 'overduePayments' as const, labelKey: 'notif.ch.overdue' },
  { key: 'gradeChanges' as const, labelKey: 'notif.ch.grades' },
  { key: 'backups' as const, labelKey: 'notif.ch.backups' },
  { key: 'followUps' as const, labelKey: 'notif.ch.followUps' },
]

export function NotificationsView() {
  const { setActiveView, setSelectedPartyId, setInventoryFilter, setKhataFilter, business } = useAppStore()
  const { t } = useI18n()
  const { channels, toggleChannel } = useNotificationStore()

  // §NOTIFICATION-FOUNDATION: Fetch real notifications from the API.
  // The hook manages items, unreadTotal, loading, error, markRead/markAllRead/dismiss.
  const { items, loading, error, unreadTotal, markRead, markAllRead, dismiss, refetch } = useNotifications()

  // §PARTIES: Still needed for the legacy "Remind Now" action which resolves
  // a party by name. Real DB notifications use the `link` field for navigation.
  const { data: parties } = useFetch<Party[]>('/api/parties', [])

  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const [showSettings, setShowSettings] = useState(false)
  const [swipingId, setSwipingId] = useState<string | null>(null)
  const [swipeX, setSwipeX] = useState(0)
  const startXRef = useRef(0)

  // PRD Part 27 §2: ShareSheet for Remind Now action
  const [showRemindSheet, setShowRemindSheet] = useState(false)
  const [remindParty, setRemindParty] = useState<{ name: string; phone?: string | null; amount: number } | null>(null)

  const currency = business?.currency || 'INR'

  const filtered = filter === 'unread' ? items.filter((n) => !n.isRead) : items

  // §HANDLE-CLICK: Click a notification → mark read + navigate via `link`.
  // The DB `link` field is the canonical deep-link target. It can be:
  //   - null (no action — just mark read)
  //   - a view name like "khata" (navigate to that view)
  //   - a URL-like string (future: parse query params for filters)
  const handleAction = useCallback(async (n: DbNotification) => {
    // §OPTIMISTIC: Mark read locally + POST to server
    await markRead(n.id)

    // §DEEP-LINK: Use the server-provided `link` field.
    // Do NOT use party-name string matching for real notifications.
    if (n.link) {
      // §LINK-SANITIZATION: Prevent XSS/open-redirect by allowing only
      // known internal view names or safe relative paths. Reject
      // javascript:, data:, http(s)://external, and other dangerous schemes.
      const knownViews = ['dashboard', 'khata', 'inventory', 'billing', 'reports', 'settings', 'sourcing', 'sale-pad', 'history']
      const safeLink = n.link.trim()
      
      // §BLOCK-DANGEROUS: reject javascript:, data:, vbscript:, and external URLs
      if (/^(javascript|data|vbscript|mailto|tel):/i.test(safeLink)) {
        console.warn('[Notifications] Blocked dangerous link:', safeLink)
        return
      }
      if (/^https?:\/\//i.test(safeLink)) {
        // Allow only same-origin relative paths (starting with /)
        // Full URLs are rejected to prevent open redirect
        console.warn('[Notifications] Blocked external URL:', safeLink)
        return
      }
      
      if (knownViews.includes(safeLink)) {
        setActiveView(safeLink as any)
      } else if (safeLink.startsWith('/')) {
        // Future: handle URL-based links with query params
        // For now, just navigate to the view if it's in the path
        const view = safeLink.split('/')[1]
        if (knownViews.includes(view)) {
          setActiveView(view as any)
        }
      }
    }
  }, [markRead, setActiveView])

  // §MARK-ALL-READ: Calls the hook's markAllRead (which POSTs to server).
  // Double-click protection is handled inside the hook.
  const handleMarkAllRead = useCallback(async () => {
    const success = await markAllRead()
    if (success) {
      toast.success('All marked as read')
    } else {
      toast.error('Failed to mark all as read')
    }
  }, [markAllRead])

  // PRD Part 27 §2: Contextual AI actions (legacy — for local notifications only)
  const handleRemindNow = (n: DbNotification) => {
    const partyName = n.body.split(' ')[0]
    const party = parties?.find((p) => p.name.includes(partyName) || n.body.includes(p.name))
    const amount = party ? Math.abs(party.balance) : 0
    setRemindParty({ name: party?.name || partyName, phone: party?.phone, amount })
    setShowRemindSheet(true)
    toast.success(t('notif.toast.reminding').replace('{name}', party?.name || partyName))
  }

  const handleOrderForecast = () => {
    toast.success(t('notif.toast.openingCatalog'))
    setActiveView('sourcing')
  }

  const handleOpenStorage = () => {
    toast.success(t('notif.toast.backupDownload'))
    const a = document.createElement('a')
    a.href = '/api/data-export?format=json'
    a.click()
  }

  // §SWIPE-TO-DISMISS: Uses the dismiss() function from useNotifications hook
  // which calls DELETE /api/notifications. The notification is permanently
  // removed from the DB (not just marked read). Optimistic removal + rollback
  // on failure is handled inside the hook.
  const handleTouchStart = (e: React.TouchEvent, id: string) => {
    startXRef.current = e.touches[0].clientX
    setSwipingId(id)
    setSwipeX(0)
  }

  const handleTouchMove = (e: React.TouchEvent, id: string) => {
    if (swipingId !== id) return
    const delta = e.touches[0].clientX - startXRef.current
    setSwipeX(delta)
  }

  const handleTouchEnd = (id: string) => {
    if (swipingId !== id) return
    const threshold = 100
    if (Math.abs(swipeX) > threshold) {
      // §DISMISS: Permanently delete via DELETE /api/notifications
      // The hook handles optimistic removal, server persistence, and rollback.
      dismiss(id).then((success) => {
        if (success) {
          toast.success('Notification dismissed')
        } else {
          toast.error('Failed to dismiss — try again')
        }
      })
    }
    setSwipingId(null)
    setSwipeX(0)
  }

  // PRD Part 27 §2: Get contextual action button for notification type
  const getContextualAction = (n: DbNotification) => {
    if (n.type === 'overdue' || n.type === 'defaulter') {
      return { label: 'Remind Now', icon: Megaphone, color: 'text-amber-600 bg-amber-100 dark:bg-amber-900/30', onClick: () => handleRemindNow(n) }
    }
    if (n.type === 'low-stock' || n.type === 'low_stock') {
      return { label: 'Order Forecast', icon: Store, color: 'text-purple-600 bg-purple-100 dark:bg-purple-900/30', onClick: handleOrderForecast }
    }
    if (n.type === 'backup') {
      return { label: 'Open File', icon: FolderOpen, color: 'text-emerald-600 bg-emerald-100 dark:bg-emerald-900/30', onClick: handleOpenStorage }
    }
    return null
  }

  return (
    <div className="space-y-4">
      {/* Header with Mark All Read + Settings gear */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold">{t('header.notifications')}</h2>
          <p className="text-[11px] text-muted-foreground">{unreadTotal} unread</p>
        </div>
        <div className="flex items-center gap-2">
          {/* PRD Part 27 §1: Mark All Read button */}
          {unreadTotal > 0 && (
            <button
              onClick={handleMarkAllRead}
              className="flex items-center gap-1 text-xs text-primary font-medium px-2 py-1.5 rounded-lg bg-primary/10 min-h-[36px]"
            >
              <CheckCheck className="w-3.5 h-3.5" /> Mark All Read
            </button>
          )}
          {/* PRD Part 27 §3: Settings gear */}
          <button
            onClick={() => setShowSettings(!showSettings)}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${showSettings ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            aria-label="Notification settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* PRD Part 27 §3: Channel Preferences Panel — ios-bottom-sheet */}
      <AnimatePresence>
        {showSettings && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowSettings(false)}
              className="ios-modal-overlay"
            />
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', stiffness: 400, damping: 32 }}
              className="ios-bottom-sheet"
            >
              <div className="ios-grabber" />
              <div className="p-4 space-y-3">
                <p className="text-xs font-semibold text-muted-foreground uppercase">{t('notif.channels')}</p>
                {CHANNEL_LABELS.map((ch) => (
                  <div key={ch.key} className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">{t(ch.labelKey)}</p>
                    </div>
                    <Switch
                      checked={channels[ch.key]}
                      onCheckedChange={() => toggleChannel(ch.key)}
                    />
                  </div>
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Filter chips — ios-segmented */}
      <div role="radiogroup" aria-label="Notification filter" className="ios-segmented">
        {(['all', 'unread'] as const).map((f) => (
          <button
            key={f}
            role="radio"
            aria-checked={filter === f}
            onClick={() => setFilter(f)}
            className="ios-segmented-btn px-3 py-1.5 text-xs font-medium"
          >
            {f === 'all' ? 'All' : `Unread (${unreadTotal})`}
          </button>
        ))}
      </div>

      {/* §LOADING-STATE: Show skeleton while fetching from API */}
      {loading && (
        <LoadingState />
      )}

      {/* §ERROR-STATE: Show error if API fails, with retry */}
      {error && !loading && (
        <ErrorState message={error} onRetry={() => refetch()} />
      )}

      {/* §NOTIFICATIONS-LIST: Only show when loaded successfully */}
      {!loading && !error && (
        <>
          {/* §EMPTY-STATE: Server returned zero notifications */}
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4">
                <Bell className="w-8 h-8 text-muted-foreground" />
              </div>
              <p className="text-sm font-medium">All caught up! 🎉</p>
              <p className="text-xs text-muted-foreground mt-1">No new notifications.</p>
            </div>
          ) : (
            <div className="space-y-2">
              <AnimatePresence>
                {filtered.map((n, i) => {
                  const meta = TYPE_META[n.type] || FALLBACK_META
                  const Icon = meta.icon
                  const ctxAction = getContextualAction(n)
                  const isSwiping = swipingId === n.id
                  const swipeOpacity = isSwiping ? Math.max(0.3, 1 - Math.abs(swipeX) / 200) : 1

                  return (
                    <motion.div
                      key={n.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0, x: isSwiping ? swipeX : 0 }}
                      exit={{ opacity: 0, x: swipeX > 0 ? 300 : -300, transition: { duration: 0.2 } }}
                      transition={{ delay: Math.min(i * 0.03, 0.3) }}
                      style={{ opacity: swipeOpacity }}
                      onTouchStart={(e) => handleTouchStart(e, n.id)}
                      onTouchMove={(e) => handleTouchMove(e, n.id)}
                      onTouchEnd={() => handleTouchEnd(n.id)}
                      className="touch-none"
                    >
                      <IOSCard className={`p-4 transition-all ${n.isRead ? 'bg-card' : 'bg-card border-primary/30 shadow-sm'}`}>
                      <div className="flex items-start gap-3" onClick={() => !isSwiping && handleAction(n)}>
                        <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${meta.bg}`}>
                          <Icon className={`w-5 h-5 ${meta.color}`} />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold flex-1 truncate">{n.title}</p>
                            {!n.isRead && <span className="w-2 h-2 rounded-full bg-primary shrink-0" />}
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{n.body}</p>
                          <div className="flex items-center justify-between mt-2">
                            <p className="text-[10px] text-muted-foreground">
                              {/* §SERVER-TIMESTAMP: Use the DB createdAt field */}
                              {timeAgo(n.createdAt)}
                            </p>
                            {n.link && (
                              <span className="text-[11px] text-primary font-medium">
                                Open →
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* PRD Part 27 §2: Contextual AI Action Button */}
                      {ctxAction && (
                        <div className="mt-2 pt-2 border-t border-border">
                          <button
                            onClick={(e) => { e.stopPropagation(); ctxAction.onClick() }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${ctxAction.color} hover:opacity-80`}
                          >
                            <ctxAction.icon className="w-3 h-3" />
                            {ctxAction.label}
                          </button>
                        </div>
                      )}
                      </IOSCard>
                    </motion.div>
                  )
                })}
              </AnimatePresence>
            </div>
          )}
        </>
      )}

      {/* Swipe hint */}
      {!loading && !error && filtered.length > 0 && (
        <p className="text-center text-[10px] text-muted-foreground/50">
          {t('notif.swipeHint')}
        </p>
      )}

      {/* PRD Part 27 §2: Remind ShareSheet */}
      <ShareSheet
        open={showRemindSheet}
        onClose={() => setShowRemindSheet(false)}
        customerName={remindParty?.name || ''}
        customerPhone={remindParty?.phone ?? null}
        shareText={remindParty ? paymentReminderMessage({
          partyName: remindParty.name,
          amount: remindParty.amount > 0 ? formatCurrency(remindParty.amount, currency) : '—',
          direction: 'receivable',
          businessName: business?.name || 'BizLedger',
        }) : ''}
        shareTitle={t('notif.reminderTitle')}
      />
    </div>
  )
}
