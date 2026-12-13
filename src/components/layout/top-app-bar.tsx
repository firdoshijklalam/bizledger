'use client'

import { useEffect } from 'react'
import { useAppStore } from '@/store/app-store'
import { useI18n } from '@/store/i18n-store'
import { useTheme } from 'next-themes'
import { Search, Bell, Moon, Sun, Languages, BookOpen, CheckCircle2 } from 'lucide-react'
import { motion } from 'framer-motion'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useMounted } from '@/hooks/use-mounted'
import { useNotificationStore } from '@/store/notification-store'
import { apiPut } from '@/hooks/use-fetch'
// §1: GlobalVoiceInput removed — replaced by draggable FloatingKeyboardMic

const VIEW_TITLES: Record<string, string> = {
  dashboard: 'dash.title',
  khata: 'khata.title',
  inventory: 'inv.title',
  billing: 'bill.title',
  reports: 'rep.title',
  'ai-tools': 'ai.tools',
  settings: 'set.title',
  notifications: 'header.notifications',
  'sale-pad': 'qa.quickSale',
  sourcing: 'B2B Sourcing',
  staff: 'Staff Management',
  history: 'History & Reports',
  'online-orders': 'Online Orders',
}

export function TopAppBar() {
  const { activeView, setActiveView, setShowSearch, business } = useAppStore()
  const { t, language, setLanguage } = useI18n()
  const { theme, setTheme } = useTheme()
  const mounted = useMounted()
  // §SHARED-UNREAD: Read unreadTotal directly from the shared Zustand store.
  // This avoids a duplicate useFetch call in TopAppBar (items are only needed
  // in NotificationsView). The store is updated by useNotifications() which
  // is called from NotificationsView + the initial fetch on app mount.
  // TopAppBar re-renders immediately when unreadTotal changes in the store.
  const unreadTotal = useNotificationStore((s) => s.unreadTotal)
  const setUnreadTotal = useNotificationStore((s) => s.setUnreadTotal)

  // §BADGE-SYNC-FALLBACK: If the shared store still shows 0 after mount,
  // fetch the unread count directly. This handles race conditions where
  // the app-shell fetch hasn't completed or failed.
  useEffect(() => {
    console.error('[TopAppBar] Badge sync effect running, unreadTotal:', unreadTotal, 'business:', !!business)
    if (unreadTotal === 0 && business) {
      let mounted = true
      let attempt = 0
      const maxAttempts = 3
      const fetchUnread = async () => {
        try {
          console.error('[TopAppBar] Fetching unread...')
          const res = await fetch('/api/notifications?limit=1')
          if (!res.ok) {
            console.warn('[TopAppBar] Unread fetch failed:', res.status)
            return
          }
          const data = await res.json()
          if (mounted) {
            console.error('[TopAppBar] Fetched unreadTotal:', data.unreadTotal)
            setUnreadTotal(data.unreadTotal ?? 0)
          }
        } catch (e) {
          console.error('[TopAppBar] Unread fetch error:', e)
          attempt++
          if (mounted && attempt < maxAttempts) {
            setTimeout(fetchUnread, 500 * attempt)
          }
        }
      }
      // Initial fetch after a short delay to allow app-shell fetch to complete
      const timer = setTimeout(fetchUnread, 500)
      // Retry if still 0 after initial fetch
      const checkTimer = setInterval(() => {
        if (!mounted) return
        const currentUnread = useNotificationStore.getState().unreadTotal
        if (currentUnread === 0) {
          fetchUnread()
        } else {
          clearInterval(checkTimer)
        }
      }, 3000)
      return () => { mounted = false; clearTimeout(timer); clearInterval(checkTimer) }
    }
  }, [business, setUnreadTotal])

  const titleKey = VIEW_TITLES[activeView] || 'app.name'

  // Debug: log render value
  console.error('[TopAppBar] RENDER unreadTotal:', unreadTotal)

  return (
    <header className="sticky top-0 z-30 h-14 ios-glass">
      <div className="flex items-center justify-between h-full px-3 sm:px-4">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            onClick={() => setActiveView('dashboard')}
            className="flex items-center gap-2 min-w-0 tactile"
            aria-label={t('nav.home')}
          >
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center shrink-0 shadow-sm">
              <BookOpen className="w-4 h-4 text-primary-foreground" />
            </div>
            <div className="min-w-0 text-left">
              <p className="text-sm font-semibold leading-tight truncate">
                {business?.name || t('app.name')}
              </p>
              <p className="text-[11px] text-muted-foreground leading-tight truncate">
                {t(titleKey)}
              </p>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10 rounded-full hover:bg-muted"
            onClick={() => setShowSearch(true)}
            aria-label={t('common.search')}
          >
            <Search className="w-5 h-5" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10 rounded-full relative hover:bg-muted"
            onClick={() => setActiveView('notifications')}
            aria-label={t('header.notifications')}
          >
            <Bell className="w-5 h-5" />
            {unreadTotal > 0 && (
              <span className="absolute top-1 right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-destructive text-destructive-foreground text-[9px] font-bold flex items-center justify-center ring-2 ring-background">
                {unreadTotal > 99 ? '99+' : unreadTotal}
              </span>
            )}
          </Button>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-10 w-10 rounded-full hover:bg-muted"
                aria-label={t('lang.pick')}
              >
                <span className="text-xs font-bold text-primary">
                  {language === 'en' ? 'EN' : language === 'bn' ? 'বাং' : 'हि'}
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-44 p-1.5 ios-glass">
              <p className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t('lang.pick')}
              </p>
              {(['en', 'bn', 'hi'] as const).map((lang) => (
                <button
                  key={lang}
                  onClick={() => {
                    setLanguage(lang)
                    apiPut('/api/app-settings', { language: lang }).catch(() => {})
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-sm transition-colors ${
                    language === lang
                      ? 'bg-primary/10 text-primary font-semibold'
                      : 'hover:bg-muted text-foreground'
                  }`}
                  aria-pressed={language === lang}
                >
                  <span>{t('lang.' + lang)}</span>
                  {language === lang && <CheckCircle2 className="w-4 h-4" />}
                </button>
              ))}
            </PopoverContent>
          </Popover>

          {mounted && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 rounded-full hover:bg-muted"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={t('common.toggleTheme')}
            >
              {theme === 'dark' ? (
                <Sun className="w-5 h-5" />
              ) : (
                <Moon className="w-5 h-5" />
              )}
            </Button>
          )}
        </div>
      </div>
    </header>
  )
}
