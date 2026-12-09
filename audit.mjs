import { chromium } from 'playwright';

const BASE_URL = 'https://bizledger-liart.vercel.app';
const EMAIL = 'owner@bizledger.app';
const PASSWORD = 'admin123';

const viewports = [
  { name: 'desktop', width: 1280, height: 720 },
  { name: 'mobile', width: 360, height: 800 }
];

const findings = {
  consoleErrors: [],
  pageErrors: [],
  networkErrors: [],
  slowApis: [],
  uiIssues: []
};

async function runAudit() {
  console.log('===== PLAYWRIGHT AUTHENTICATED AUDIT START =====');
  console.log(`Target: ${BASE_URL}`);
  console.log(`Test user: ${EMAIL}`);
  
  const browser = await chromium.launch({
    headless: true,
    channel: 'chrome'
  });

  try {
    for (const viewport of viewports) {
      console.log(`\n--- Testing ${viewport.name} (${viewport.width}x${viewport.height}) ---`);
      
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height }
      });
      
      const page = await context.newPage();
      
      // Attach error listeners
      page.on('console', msg => {
        if (msg.type() === 'error') {
          findings.consoleErrors.push({
            viewport: viewport.name,
            text: msg.text(),
            location: msg.location()
          });
        }
      });
      
      page.on('pageerror', err => {
        findings.pageErrors.push({
          viewport: viewport.name,
          message: err.message,
          stack: err.stack
        });
      });
      
      page.on('requestfailed', req => {
        findings.networkErrors.push({
          viewport: viewport.name,
          url: req.url(),
          failure: req.failure()?.errorText
        });
      });
      
      // Track slow APIs
      const requestStartTimes = new Map();
      page.on('request', req => {
        if (req.url().includes('/api/')) {
          requestStartTimes.set(req, Date.now());
        }
      });
      
      page.on('response', res => {
        const start = requestStartTimes.get(res.request());
        if (start && Date.now() - start > 3000) {
          findings.slowApis.push({
            viewport: viewport.name,
            url: res.url(),
            status: res.status(),
            durationMs: Date.now() - start
          });
        }
        requestStartTimes.delete(res.request());
      });
      
      // Navigate to login page
      console.log('Navigating to login page...');
      await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      
      // Fill login form
      console.log('Filling login form...');
      await page.fill('input[type="email"]', EMAIL);
      await page.fill('input[type="password"]', PASSWORD);
      await page.click('button:has-text("Sign In")');
      
      // Wait for redirect to dashboard
      console.log('Waiting for redirect...');
      await page.waitForURL(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      
      // Critical: wait for app bootstrap (fetches /api/business, /api/app-settings)
      console.log('Waiting for app bootstrap (3s)...');
      await page.waitForTimeout(3000);
      
      // Check for API errors on initial load
      console.log('Checking initial load API calls...');
      
      // Click bottom nav tabs to exercise core routes
      const tabs = ['Dashboard', 'Invoices', 'Parties', 'Reports'];
      
      for (const tabName of tabs) {
        try {
          console.log(`Clicking ${tabName} tab...`);
          const btn = page.locator('nav.fixed.bottom-0 button[aria-label*="' + tabName + '" i]').first();
          await btn.click({ force: true, timeout: 10000 });
          await page.waitForTimeout(1500);
        } catch (e) {
          findings.uiIssues.push({
            viewport: viewport.name,
            action: `Click ${tabName} tab`,
            error: e.message
          });
        }
      }
      
      // Test More sheet
      try {
        console.log('Opening More sheet...');
        await page.locator('nav.fixed.bottom-0 button[aria-label*="More" i]').first().click({ force: true });
        await page.waitForTimeout(500);
        
        const moreItems = ['Parties', 'Products', 'Settings'];
        for (const item of moreItems) {
          try {
            await page.locator('div.fixed.bottom-0.z-[60] button:has-text("' + item + '")').first().click({ force: true });
            await page.waitForTimeout(1000);
          } catch (e) {
            findings.uiIssues.push({
              viewport: viewport.name,
              action: `Click More > ${item}`,
              error: e.message
            });
          }
        }
      } catch (e) {
        findings.uiIssues.push({
          viewport: viewport.name,
          action: 'Open More sheet',
          error: e.message
        });
      }
      
      await context.close();
    }
    
  } finally {
    await browser.close();
  }
  
  // Print results
  console.log('\n===== PLAYWRIGHT AUTHENTICATED AUDIT RESULTS =====');
  console.log(`Console errors: ${findings.consoleErrors.length}`);
  findings.consoleErrors.forEach(e => console.log(`  - [${e.viewport}] ${e.text}`));
  
  console.log(`\nPage JS errors: ${findings.pageErrors.length}`);
  findings.pageErrors.forEach(e => console.log(`  - [${e.viewport}] ${e.message}`));
  
  console.log(`\nNetwork failures: ${findings.networkErrors.length}`);
  findings.networkErrors.forEach(e => console.log(`  - [${e.viewport}] ${e.url} (${e.failure})`));
  
  console.log(`\nSlow APIs (>3s): ${findings.slowApis.length}`);
  findings.slowApis.forEach(e => console.log(`  - [${e.viewport}] ${e.url} - ${e.status} - ${e.durationMs}ms`));
  
  console.log(`\nUI issues: ${findings.uiIssues.length}`);
  findings.uiIssues.forEach(e => console.log(`  - [${e.viewport}] ${e.action}: ${e.error}`));
  
  // Summary metrics
  const appSettings500 = findings.networkErrors.filter(e => e.url.includes('/api/app-settings') && e.failure?.includes('500')).length;
  const auth401s = findings.networkErrors.filter(e => e.failure?.includes('401') || e.url.includes('/api/auth/login') && e.failure?.includes('401')).length;
  
  console.log('\n===== KEY METRICS =====');
  console.log(`/api/app-settings 500 errors: ${appSettings500}`);
  console.log(`401 errors: ${auth401s}`);
  console.log(`Slow APIs (>3s): ${findings.slowApis.length}`);
  console.log(`Total console errors: ${findings.consoleErrors.length}`);
  
  return findings;
}

runAudit().catch(console.error);