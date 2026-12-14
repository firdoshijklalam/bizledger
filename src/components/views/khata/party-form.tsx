'use client'

import { useAppStore } from '@/store/app-store'
import { useI18n } from '@/store/i18n-store'
import { useFetch, apiPost, apiPut } from '@/hooks/use-fetch'
import type { Party, PartyType, QualityGrade } from '@/lib/types'
import {
  Dialog, FormDialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toast } from 'sonner'
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { User, Phone, FileText, MapPin, CreditCard } from 'lucide-react'
import { useVoiceInput } from '@/hooks/use-voice-input'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  partyId?: string | null
  // §ON-SUCCESS: Called when a party is created or updated. Passes the full
  // party object so callers (e.g. SalePadView) can auto-select the customer.
  onSuccess?: (party: Party) => void
  // §STEP-4E-REVIEW: Optional initial party type for new-party creation.
  // When set, the form opens with this type pre-selected.
  initialType?: PartyType
}

export function PartyForm({ open, onOpenChange, partyId, onSuccess, initialType }: Props) {
  const { triggerRefresh, setSelectedPartyId } = useAppStore()
  const { t } = useI18n()
  const { data: existing } = useFetch<Party>(partyId ? `/api/parties/${partyId}` : null, [partyId, open])

  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [type, setType] = useState<PartyType>('customer')
  const [grade, setGrade] = useState<QualityGrade>('B')
  const [openingBalance, setOpeningBalance] = useState('0')
  const [balanceType, setBalanceType] = useState<'receivable' | 'payable'>('receivable')
  const [creditLimit, setCreditLimit] = useState('')
  const [address, setAddress] = useState('')
  const [gstin, setGstin] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)

  // §3: Voice input support — register ALL text inputs with global mic
  const nameVoice = useVoiceInput<HTMLInputElement>((text) => setName(text))
  const phoneVoice = useVoiceInput<HTMLInputElement>((text) => setPhone(text))
  const gstinVoice = useVoiceInput<HTMLInputElement>((text) => setGstin(text))
  const addressVoice = useVoiceInput<HTMLTextAreaElement>((text) => setAddress(text))
  const notesVoice = useVoiceInput<HTMLTextAreaElement>((text) => setNotes(text))

  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setPhone(existing.phone || '')
      setType(existing.type as PartyType)
      setGrade(existing.qualityGrade as QualityGrade)
      setOpeningBalance(String(Math.abs(existing.openingBalance)))
      setBalanceType(existing.openingBalance >= 0 ? 'receivable' : 'payable')
      // §PHASE-B/MEDIUM-1.6: `String(0)` must survive round-trip — the old
      // `existing.creditLimit ? ... : ''` rendered 0 as empty, so saving
      // re-sent null and silently converted "no credit allowed" to unlimited.
      setCreditLimit(existing.creditLimit != null ? String(existing.creditLimit) : '')
      setAddress(existing.address || '')
      setGstin(existing.gstin || '')
      setNotes(existing.notes || '')
    } else if (!partyId) {
      setName(''); setPhone(''); setType(initialType ?? 'customer'); setGrade('B')
      setOpeningBalance('0'); setBalanceType('receivable')
      setCreditLimit(''); setAddress(''); setGstin(''); setNotes('')
    }
  }, [existing, partyId, open, initialType])

  const isCustomer = type === 'customer' || type === 'both'
  const isSupplier = type === 'supplier' || type === 'both'

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error('Please enter a name')
      return
    }
    setSaving(true)
    try {
      const balance = Number(openingBalance) || 0
      const signedBalance = balanceType === 'payable' ? -balance : balance
      const trimmedCreditLimit = creditLimit.trim()
      const payload = {
        name: name.trim(),
        phone: phone.trim(),
        type,
        qualityGrade: grade,
        openingBalance: signedBalance,
        balance: signedBalance,
        // §PHASE-B/MEDIUM-1.6: send 0 when the merchant typed 0 (explicit
        // zero-credit limit); only empty/whitespace input means "no limit" (null).
        creditLimit: trimmedCreditLimit === '' ? null : Number(trimmedCreditLimit),
        address: address.trim(),
        gstin: gstin.trim(),
        notes: notes.trim(),
      }
      if (partyId) {
        const updated = await apiPut(`/api/parties/${partyId}`, payload)
        toast.success('Party updated')
        setSelectedPartyId(updated.id)
        if (onSuccess) onSuccess(updated)
      } else {
        const created = await apiPost('/api/parties', payload)
        toast.success('Party added')
        setSelectedPartyId(created.id)
        if (onSuccess) onSuccess(created)
      }
      triggerRefresh()
      onOpenChange(false)
    } catch (e) {
      toast.error('Failed to save: ' + String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <FormDialogContent aria-describedby={undefined} className="max-w-md">
        <DialogHeader>
          <DialogTitle>{partyId ? 'Edit Party' : t('khata.addParty')}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div>
            <Label className="text-xs mb-1.5 block">{t('common.type')}</Label>
            <div role="radiogroup" aria-label={t('common.type')} className="ios-segmented">
              {(['customer', 'supplier', 'both'] as PartyType[]).map((tp) => (
                <button
                  key={tp}
                  role="radio"
                  aria-checked={type === tp}
                  onClick={() => setType(tp)}
                  className="ios-segmented-btn flex items-center justify-center px-3 py-2.5 text-xs font-medium min-h-[44px]"
                >
                  {t(`common.${tp}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="name" className="text-xs">{t('common.name')} *</Label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input id="name" {...nameVoice} value={name} onChange={(e) => setName(e.target.value)} className="ios-input pl-9 h-11" placeholder="Amit Trading" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="phone" className="text-xs">{t('set.phone')}</Label>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input id="phone" {...phoneVoice} value={phone} onChange={(e) => setPhone(e.target.value)} className="ios-input pl-9 h-11" placeholder="+91 98300 12345" inputMode="tel" />
            </div>
          </div>

          <AnimatePresence mode="wait">
            {isCustomer && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="space-y-4 overflow-hidden"
              >
                <div className="space-y-1.5">
                  <Label className="text-xs">Quality Grade</Label>
                  <div role="radiogroup" aria-label="Quality Grade" className="ios-segmented">
                    {(['A', 'B', 'C', 'D', 'E'] as QualityGrade[]).map((g) => {
                      const gradeColors: Record<string, { bg: string; color: string }> = {
                        A: { bg: 'oklch(0.6 0.15 152 / 0.15)', color: 'oklch(0.6 0.15 152)' },
                        B: { bg: 'oklch(0.6 0.1 180 / 0.15)', color: 'oklch(0.6 0.1 180)' },
                        C: { bg: 'oklch(0.75 0.15 85 / 0.15)', color: 'oklch(0.75 0.15 85)' },
                        D: { bg: 'oklch(0.7 0.15 45 / 0.15)', color: 'oklch(0.7 0.15 45)' },
                        E: { bg: 'oklch(0.6 0.2 25 / 0.15)', color: 'oklch(0.6 0.2 25)' },
                      }
                      const colors = gradeColors[g] ?? gradeColors.B
                      return (
                        <button
                          key={g}
                          role="radio"
                          aria-checked={grade === g}
                          onClick={() => setGrade(g)}
                          className="ios-segmented-btn flex items-center justify-center py-2.5 text-sm font-bold min-h-[44px]"
                          style={grade === g ? { backgroundColor: colors.bg, color: colors.color } as React.CSSProperties : undefined}
                        >
                          {g}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="credit" className="text-xs flex items-center gap-1">
                    <CreditCard className="w-3 h-3" /> Credit Limit (₹)
                  </Label>
                  <Input id="credit" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} className="ios-input h-11" placeholder="50000" inputMode="numeric" />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait">
            {isSupplier && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="space-y-1.5 overflow-hidden"
              >
                <Label htmlFor="gstin" className="text-xs">{t('set.gstin')}</Label>
                <Input id="gstin" {...gstinVoice} value={gstin} onChange={(e) => setGstin(e.target.value)} className="ios-input h-11" placeholder="19ABCDE1234F1Z5" />
              </motion.div>
            )}
          </AnimatePresence>

          {!partyId && (
            <div className="space-y-1.5">
              <Label className="text-xs">Opening Balance</Label>
              <div className="flex gap-2">
                <Input value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} className="ios-input h-11 flex-1" inputMode="numeric" />
                <div role="radiogroup" aria-label="Balance Type" className="ios-segmented flex-1 w-auto">
                  <button
                    role="radio"
                    aria-checked={balanceType === 'receivable'}
                    onClick={() => setBalanceType('receivable')}
                    className="ios-segmented-btn flex items-center justify-center px-2 py-2 text-xs font-medium min-h-[44px]"
                  >
                    {t('khata.receivables')}
                  </button>
                  <button
                    role="radio"
                    aria-checked={balanceType === 'payable'}
                    onClick={() => setBalanceType('payable')}
                    className="ios-segmented-btn flex items-center justify-center px-2 py-2 text-xs font-medium min-h-[44px]"
                  >
                    {t('khata.payables')}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="address" className="text-xs">{t('set.address')}</Label>
            <div className="relative">
              <MapPin className="absolute left-3 top-3 w-4 h-4 text-muted-foreground" />
              <Textarea id="address" {...addressVoice} value={address} onChange={(e) => setAddress(e.target.value)} className="ios-input pl-9 min-h-[60px]" placeholder="Address" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="notes" className="text-xs flex items-center gap-1">
              <FileText className="w-3 h-3" /> Internal Notes
            </Label>
            <Textarea id="notes" {...notesVoice} value={notes} onChange={(e) => setNotes(e.target.value)} className="ios-input min-h-[50px]" placeholder="Notes about this party…" />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="h-11">
            {t('common.cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving} className="h-11 flex-1">
            {saving ? 'Saving…' : t('common.save')}
          </Button>
        </DialogFooter>
      </FormDialogContent>
    </Dialog>
  )
}
