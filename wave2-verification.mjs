import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  
  // Real mobile context - NOT window.resizeTo
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
    isMobile: true,
    deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (Linux; Android 10; Pixel 3) AppleWebKit/537.36'
  });
  
  const page = await context.newPage();
  
  // Capture console errors
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  
  // Capture network errors
  const networkErrors = [];
  page.on('response', resp => {
    if (resp.status() >= 400) networkErrors.push(`${resp.status()} ${resp.url()}`);
  });

  console.log('=== NAVIGATE TO LIVE APP ===');
  await page.goto('https://bizledger-liart.vercel.app', { waitUntil: 'networkidle', timeout: 60000 });
  
  // Login
  console.log('=== LOGIN ===');
  await page.fill('input[type="email"]', 'owner@bizledger.app');
  await page.fill('input[type="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(3000);
  
  const afterLoginUrl = page.url();
  console.log(`After login URL: ${afterLoginUrl}`);
  
  // Take initial screenshot
  await page.screenshot({ path: '01-dashboard-mobile.png', fullPage: true });
  console.log('Screenshot: 01-dashboard-mobile.png');

  // ============================================================
  // CLAIM 1: Bottom Tab Navigation - click all 5 tabs, check visible content
  // ============================================================
  console.log('\n=== CLAIM 1: Bottom Tab Navigation ===');
  const tabs = [
    { name: 'Home', label: 'Home' },
    { name: 'Khata', label: 'Khata' },
    { name: 'Inventory', label: 'Inventory' },
    { name: 'Billing', label: 'Billing' },
    { name: 'More', label: 'More' }
  ];
  
  for (const tab of tabs) {
    console.log(`\n--- Clicking "${tab.name}" tab ---`);
    await page.click(`button[aria-label="${tab.label}"]`);
    await page.waitForTimeout(1500);
    
    // Check visible heading/content (NOT URL)
    const visibleText = await page.evaluate(() => document.body.innerText);
    const hasDashboard = visibleText.includes('Business Overview') || visibleText.includes('Total Sales');
    const hasKhata = visibleText.includes('Digital Khata') || visibleText.includes('You\'ll Receive');
    const hasInventory = visibleText.includes('Inventory') && visibleText.includes('Add Product');
    const hasBilling = visibleText.includes('Billing') || visibleText.includes('Quick Sale');
    const hasMore = visibleText.includes('More Options') || visibleText.includes('Operations');
    
    console.log(`  URL: ${page.url()}`);
    console.log(`  Dashboard visible: ${hasDashboard}`);
    console.log(`  Khata visible: ${hasKhata}`);
    console.log(`  Inventory visible: ${hasInventory}`);
    console.log(`  Billing visible: ${hasBilling}`);
    console.log(`  More visible: ${hasMore}`);
    
    await page.screenshot({ path: `02-tab-${tab.name.toLowerCase()}.png`, fullPage: true });
  }

  // ============================================================
  // CLAIM 2: More Sheet Content Bleed
  // ============================================================
  console.log('\n=== CLAIM 2: More Sheet Content Bleed ===');
  
  // Click More tab
  await page.click('button[aria-label="More"]');
  await page.waitForTimeout(1000);
  
  // Check if More sheet is open
  const moreSheetOpen = await page.locator('.ios-bottom-sheet').isVisible();
  console.log(`More sheet open: ${moreSheetOpen}`);
  
  // Get More sheet visible items
  const moreItems = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('button, [role="menuitem"]'))
      .filter(el => el.offsetParent !== null && el.innerText.trim().length > 2)
      .map(el => el.innerText.trim());
    return items;
  });
  console.log(`More sheet items (visible): ${moreItems.join(', ')}`);
  
  await page.screenshot({ path: '03-more-sheet.png', fullPage: true });
  
  // Click Khata from More sheet
  await page.click('button:has-text("Khata")');
  await page.waitForTimeout(1500);
  
  // Check if More sheet closed and Khata opened
  const moreClosed = !(await page.locator('.ios-bottom-sheet').isVisible());
  const khataVisible = await page.evaluate(() => document.body.innerText.includes('Digital Khata'));
  console.log(`More sheet closed after navigation: ${moreClosed}`);
  console.log(`Khata view visible: ${khataVisible}`);
  
  await page.screenshot({ path: '04-khata-from-more.png', fullPage: true });

  // ============================================================
  // CLAIM 3: Khata Party Detail Overlay
  // ============================================================
  console.log('\n=== CLAIM 3: Khata Party Detail Overlay ===');
  
  // Click a party (Firdosh Alam)
  await page.click('button:has-text("Firdosh Alam")');
  await page.waitForTimeout(2000);
  
  // Check for Party Detail overlay (z-80)
  const partyDetailOverlay = await page.locator('.fixed.inset-0.z-80, .fixed.z-80').isVisible();
  console.log(`Party Detail overlay (z-80) visible: ${partyDetailOverlay}`);
  
  // Check for You Gave / You Got buttons
  const hasYouGave = await page.evaluate(() => document.body.innerText.includes('You Gave') || document.body.innerText.includes('You\'ll Get'));
  const hasYouGot = await page.evaluate(() => document.body.innerText.includes('You Got') || document.body.innerText.includes('You\'ll Pay'));
  console.log(`You Gave/Receive visible: ${hasYouGave}`);
  console.log(`You Got/Pay visible: ${hasYouGot}`);
  
  // Check for More sheet bleed in Party Detail
  const moreBleed = await page.evaluate(() => document.body.innerText.includes('Fulfillment') || document.body.innerText.includes('Online Orders'));
  console.log(`More sheet content bleed in Party Detail: ${moreBleed}`);
  
  await page.screenshot({ path: '05-party-detail.png', fullPage: true });
  
  // Close with Escape
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // ============================================================
  // CLAIM 4: Invoices List Access via FAB "View Invoices"
  // ============================================================
  console.log('\n=== CLAIM 4: Invoices List Access ===');
  
  // Click FAB
  await page.click('button[aria-label="Quick Actions"]');
  await page.waitForTimeout(1000);
  
  // Check FAB menu items
  const fabItems = await page.evaluate(() => {
    const container = document.querySelector('.fixed.z-50.w-56');
    if (!container) return [];
    return Array.from(container.querySelectorAll('button'))
      .filter(el => el.offsetParent !== null && el.innerText.trim().length > 2)
      .map(el => el.innerText.trim());
  });
  console.log(`FAB menu items: ${fabItems.join(', ')}`);
  
  // Click View Invoices
  await page.click('button:has-text("View Invoices")');
  await page.waitForTimeout(2000);
  
  // Check where we landed
  const invoicesView = await page.evaluate(() => {
    const text = document.body.innerText;
    return {
      hasInvoices: text.includes('Invoices') || text.includes('All') || text.includes('Paid') || text.includes('Unpaid'),
      hasSalePad: text.includes('Quick Sale') && text.includes('Cart'),
      hasKhata: text.includes('Digital Khata'),
      hasBilling: text.includes('Billing')
    };
  });
  console.log(`After View Invoices click: ${JSON.stringify(invoicesView)}`);
  
  await page.screenshot({ path: '06-view-invoices.png', fullPage: true });
  
  // Close FAB
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // ============================================================
  // CLAIM 5: SalePad Payment Modes & Done Button
  // ============================================================
  console.log('\n=== CLAIM 5: SalePad Payment Modes & Done ===');
  
  // Click FAB -> Quick Sale
  await page.click('button[aria-label="Quick Actions"]');
  await page.waitForTimeout(500);
  await page.click('button:has-text("Quick Sale")');
  await page.waitForTimeout(2000);
  
  // Add 2 products
  await page.click('button:has-text("মহারাজ")');
  await page.waitForTimeout(500);
  await page.click('button:has-text("উৎসব")');
  await page.waitForTimeout(500);
  
  // Check payment mode selector
  const paymentModes = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    return buttons
      .filter(b => b.innerText.includes('Cash') || b.innerText.includes('UPI') || b.innerText.includes('Credit') || b.innerText.includes('Cash'))
      .map(b => b.innerText.trim());
  });
  console.log(`Payment modes visible: ${paymentModes.join(', ')}`);
  
  // Check Done button and click it
  const doneBtn = await page.locator('button:has-text("Done")');
  const doneVisible = await doneBtn.isVisible();
  console.log(`Done button visible: ${doneVisible}`);
  
  if (doneVisible) {
    await doneBtn.click();
    await page.waitForTimeout(2000);
    
    // Check for payment modal or toast
    const hasPaymentModal = await page.locator('[role="dialog"]').isVisible();
    const hasToast = await page.locator('.sonner-toast').isVisible();
    console.log(`Payment modal opened: ${hasPaymentModal}`);
    console.log(`Toast shown: ${hasToast}`);
    
    // Check for validation toast (customer required for ledger due)
    const toastText = await page.evaluate(() => {
      const toast = document.querySelector('.sonner-toast');
      return toast ? toast.innerText : 'none';
    });
    console.log(`Toast text: ${toastText}`);
  }
  
  await page.screenshot({ path: '07-salepad-payment.png', fullPage: true });
  
  // Close FAB
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // ============================================================
  // SUMMARY
  // ============================================================
  console.log('\n=== CONSOLE ERRORS ===');
  consoleErrors.forEach(e => console.log(`  ERROR: ${e}`));
  
  console.log('\n=== NETWORK ERRORS ===');
  networkErrors.forEach(e => console.log(`  ERROR: ${e}`));
  
  await browser.close();
  console.log('\n=== VERIFICATION COMPLETE ===');
})();