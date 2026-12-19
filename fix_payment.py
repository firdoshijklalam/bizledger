# Read the original file
with open('src/components/views/sale-pad-view.tsx', 'r') as f:
    content = f.read()

old_section = '''            {/* §4: Payment Mode split matrix — underneath Actual Price */}
            <div className="mt-3 p-3 rounded-xl bg-muted/30 border border-border/50">
              <p className="text-[10px] text-muted-foreground uppercase mb-2 font-medium">{t('sale.bill.splitPayment')}</p>
              <div className="grid grid-cols-2 gap-2">
                {/* Cash split */}
                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <Wallet className="w-3 h-3" /> Cash ₹
                  </label>
                  <Input
                    value={splitCash}
                    onChange={(e) => setSplitCash(e.target.value)}
                    className="h-9 text-sm"
                    inputMode="numeric"
                    placeholder="0"
                  />
                </div>
                {/* UPI split */}
                <div className="space-y-1">
                  <button
                    onClick={() => setPaymentMode(paymentMode === 'upi' ? 'cash' : 'upi')}
                    className="text-[10px] text-muted-foreground flex items-center gap-1 w-full"
                  >
                    <QrCode className={`w-3 h-3 ${paymentMode === 'upi' ? 'text-violet-600' : ''}`} />
                    UPI ₹
                    {paymentMode === 'upi' && <span className="ml-auto text-[9px] text-violet-600">{t('sale.bill.qrOn')}</span>}
                    {/* §3: Green checkmark when UPI amount matches expected total */}
                    {splitUpiNum > 0 && splitUpiNum >= roundedTotal && (
                      <span className="text-emerald-600 font-bold ml-1">✅</span>
                    )}
                  </button>
                  <div className="relative">
                    <Input
                      value={splitUpi}
                      onChange={(e) => { setSplitUpi(e.target.value); setPaymentMode('upi') }}
                      className={`h-9 text-sm ${paymentMode === 'upi' ? 'border-violet-400' : ''} ${splitUpiNum > 0 && splitUpiNum >= roundedTotal ? 'pr-8 border-emerald-400' : ''}`}
                      inputMode="numeric"
                      placeholder="0"
                    />
                    {/* §3: Green checkmark inside UPI field when amount matches */}
                    {splitUpiNum > 0 && splitUpiNum >= roundedTotal && (
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-emerald-500 text-sm">✓</span>
                    )}
                  </div>
                  {/* §3: Status text under UPI field */}
                  {splitUpiNum > 0 && (
                    <p className={`text-[9px] ${splitUpiNum >= roundedTotal ? 'text-emerald-600 font-medium' : 'text-muted-foreground'}`}>
                      {splitUpiNum >= roundedTotal
                        ? t('sale.split.exact')
                        : t('sale.split.remaining').replace('{amount}', (roundedTotal - splitUpiNum).toFixed(2))}
                    </p>
                  )}
                </div>
                {/* §1: Credit split input REMOVED — user uses Cash + UPI only.
                    Ledger Due is calculated automatically when Total Input < Actual Price. */}
                {/* Cheque */}
                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <FileCheck className="w-3 h-3" /> Cheque No
                  </label>
                  <Input
                    value={splitChequeNo}
                    onChange={(e) => setSplitChequeNo(e.target.value)}
                    className="h-9 text-sm"
                    placeholder="CHQ-001234"
                  />
                </div>
              </div'''

new_section = '''            {/* §4: Payment Mode split matrix — underneath Actual Price */}
            <div className="mt-3 p-3 rounded-xl bg-muted/30 border border-border/50">
              <p className="text-[10px] text-muted-foreground uppercase mb-2 font-medium">{t('sale.bill.splitPayment')}</p>
              {/* Payment Mode Selector — 3-mode segmented control */}
              <div className="ios-segmented mb-3" role="radiogroup" aria-label={t('sale.bill.paymentMode')}>
                <button
                  role="radio"
                  aria-checked={paymentMode === 'cash'}
                  onClick={() => setPaymentMode('cash')}
                  className={`ios-segmented-btn ${paymentMode === 'cash' ? 'data-[active]="true"' : ''}`}
                >
                  <Wallet className="w-3.5 h-3.5 mr-1" /> Cash
                </button>
                <button
                  role="radio"
                  aria-checked={paymentMode === 'upi'}
                  onClick={() => setPaymentMode('upi')}
                  className={`ios-segmented-btn ${paymentMode === 'upi' ? 'data-[active]="true"' : ''}`}
                >
                  <QrCode className="w-3.5 h-3.5 mr-1" /> UPI
                </button>
                <button
                  role="radio"
                  aria-checked={paymentMode === 'credit'}
                  onClick={() => { if (customer) setPaymentMode('credit'); else triggerBlueCustomerBox() }}
                  className={`ios-segmented-btn ${paymentMode === 'credit' ? 'data-[active]="true"' : ''} ${!customer ? 'opacity-50' : ''}`}
                  disabled={!customer}
                >
                  <CreditCard className="w-3.5 h-3.5 mr-1" /> Credit
                </button>
              </div>

              {/* Split payment inputs based on selected mode */}
              <div className="space-y-3">
                {/* Cash input — always visible */}
                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <Wallet className="w-3 h-3" /> Cash ₹
                  </label>
                  <Input
                    value={splitCash}
                    onChange={(e) => setSplitCash(e.target.value)}
                    className={`h-9 text-sm ${paymentMode === 'cash' ? 'border-emerald-400' : ''}`}
                    inputMode="numeric"
                    placeholder="0"
                  />
                </div>

                {/* UPI input — visible when UPI mode or has UPI amount */}
                {(paymentMode === 'upi' || splitUpiNum > 0) && (
                  <div className="space-y-1">
                    <button
                      onClick={() => setPaymentMode(paymentMode === 'upi' ? 'cash' : 'upi')}
                      className={`text-[10px] text-muted-foreground flex items-center gap-1 w-full ${paymentMode === 'upi' ? 'text-violet-600' : ''}`}
                    >
                      <QrCode className={`w-3 h-3 ${paymentMode === 'upi' ? 'text-violet-600' : ''}`} />
                      UPI ₹
                      {paymentMode === 'upi' && <span className="ml-auto text-[9px] text-violet-600">{t('sale.bill.qrOn')}</span>}
                      {splitUpiNum > 0 && splitUpiNum >= roundedTotal && (
                        <span className="text-emerald-600 font-bold ml-1">✅</span>
                      )}
                    </button>
                    <div className="relative">
                      <Input
                        value={splitUpi}
                        onChange={(e) => { setSplitUpi(e.target.value); setPaymentMode('upi') }}
                        className={`h-9 text-sm ${paymentMode === 'upi' ? 'border-violet-400' : ''} ${splitUpiNum > 0 && splitUpiNum >= roundedTotal ? 'pr-8 border-emerald-400' : ''}`}
                        inputMode="numeric"
                        placeholder="0"
                      />
                      {splitUpiNum > 0 && splitUpiNum >= roundedTotal && (
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-emerald-500 text-sm">✓</span>
                      )}
                    </div>
                    {splitUpiNum > 0 && (
                      <p className={`text-[9px] ${splitUpiNum >= roundedTotal ? 'text-emerald-600 font-medium' : 'text-muted-foreground'}`}>
                        {splitUpiNum >= roundedTotal
                          ? t('sale.split.exact')
                          : t('sale.split.remaining').replace('{amount}', (roundedTotal - splitUpiNum).toFixed(2))}
                      </p>
                    )}
                  </div>
                )}

                {/* Credit input — visible when Credit mode or has credit amount (ledgerDue) */}
                {(paymentMode === 'credit' || ledgerDue > 0) && (
                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                      <CreditCard className="w-3 h-3" /> Credit (Ledger Due) ₹
                    </label>
                    <div className="relative">
                      <Input
                        value={ledgerDue.toFixed(2)}
                        readOnly
                        className={`h-9 text-sm ${paymentMode === 'credit' ? 'border-amber-400' : 'border-border bg-muted/50'}`}
                        inputMode="numeric"
                      />
                    </div>
                    {!customer && (
                      <p className="text-[9px] text-amber-600">{t('sale.credit.needCustomer')}</p>
                    )}
                  </div>
                )}

                {/* Cheque */}
                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <FileCheck className="w-3 h-3" /> Cheque No
                  </label>
                  <Input
                    value={splitChequeNo}
                    onChange={(e) => setSplitChequeNo(e.target.value)}
                    className="h-9 text-sm"
                    placeholder="CHQ-001234"
                  />
                </div>
              </div'''

if old_section in content:
    new_content = content.replace(old_section, new_section)
    with open('src/components/views/sale-pad-view.tsx', 'w') as f:
        f.write(new_content)
    print("Replacement successful!")
else:
    print("Old section not found!")
    # Debug: find similar content
    idx = content.find("§4: Payment Mode split matrix")
    if idx >= 0:
        print(f"Found at index {idx}")
        print(content[idx:idx+500])
    else:
        print("Not found at all")

print("Done")