/**
 * Zeko API v2 live check: schedule, then cancel, a Zeko HR interview from the
 * Candidate Pipeline drawer, against the real Zeko v2 API.
 *
 *   ZEKO_LIVE=1 E2E_HEADED=1 npx playwright test e2e/zeko-v2-live.spec.js
 *
 * Skipped unless ZEKO_LIVE=1: it makes a REAL booking at Zeko. Outside
 * production the backend sends Zeko the internal test inbox and ZEKO_TEST_PHONE
 * instead of the candidate's own, and the test cancels the booking at the end.
 *
 * Needs the fixture journey (default 2899 "Zeko Token Test", stage zeko_hr,
 * no live Zeko booking) and a published HR job (default "HR Interview -
 * Associate Accountant"). Override with ZEKO_LIVE_JOURNEY / ZEKO_LIVE_JOB.
 */
import { test, expect } from '@playwright/test';
import dayjs from 'dayjs';

const LIVE = process.env.ZEKO_LIVE === '1';
const JOURNEY = process.env.ZEKO_LIVE_JOURNEY || '2899';
const JOB = process.env.ZEKO_LIVE_JOB || 'HR Interview - Associate Accountant';
const SHOT = process.env.ZEKO_SHOT_DIR;

const drawer = (page) => page.locator('.ant-drawer-open .ant-drawer-content-wrapper:visible');
const modal = (page, title) => page.locator('.ant-modal:visible').filter({ hasText: title });

test.describe('Zeko API v2 (live)', () => {
  test.skip(!LIVE, 'Set ZEKO_LIVE=1 to make a real Zeko booking.');
  test.describe.configure({ mode: 'serial' });

  test('schedule then cancel a Zeko HR interview through v2', async ({ page }) => {
    await page.goto(`/pipeline?candidate=${JOURNEY}`);
    await expect(drawer(page)).toBeVisible({ timeout: 60_000 });

    const scheduleBtn = drawer(page).getByRole('button', { name: 'Schedule Interview' });
    const staleCancel = drawer(page).getByRole('button', { name: 'Cancel Interview' });
    await expect(scheduleBtn.or(staleCancel).first()).toBeVisible({ timeout: 30_000 });
    if (SHOT) await page.screenshot({ path: `${SHOT}/1-drawer.png` });

    // A window left on the row by an earlier run: clear it through the UI first.
    // Zeko holds no booking for it, so v2 answers 404 "No emails found in the
    // schedule", which the ATS treats as best effort and still cancels the row.
    if (await staleCancel.isVisible()) {
      await staleCancel.click();
      const pre = modal(page, 'Confirm Cancel Interview');
      await expect(pre).toBeVisible();
      await pre.locator('textarea').fill('Zeko API v2 migration test - clear stale window');
      const preRes = page.waitForResponse((r) => r.url().includes('/api/screening/analytics/cancel') && r.request().method() === 'POST');
      await pre.getByRole('button', { name: 'Yes, Cancel Interview' }).click();
      const pres = await preRes;
      console.log(`pre-clean cancel -> HTTP ${pres.status()} ${JSON.stringify(await pres.json().catch(() => ({}))).slice(0, 300)}`);
      expect(pres.status()).toBe(200);
      await expect(scheduleBtn).toBeVisible({ timeout: 30_000 });
      if (SHOT) await page.screenshot({ path: `${SHOT}/1b-precleaned.png` });
    }

    // --- Schedule -------------------------------------------------------------
    await scheduleBtn.click();
    const dlg = modal(page, 'Schedule Zeko Interview');
    await expect(dlg).toBeVisible();

    await dlg.locator('.ant-select').filter({ hasText: 'Select a Zeko job' }).click();
    await page.keyboard.type(JOB);
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: JOB }).first().click();

    // Tomorrow: opens 9:00 AM, closes 6:00 PM (the fields' default hours).
    const day = dayjs().add(1, 'day').format('ddd, DD MMM YYYY');
    for (const placeholder of ['Window opens', 'Window closes']) {
      const input = dlg.getByPlaceholder(placeholder);
      await input.click();
      await input.fill(day);
      await input.press('Enter');
    }
    if (SHOT) await page.screenshot({ path: `${SHOT}/2-schedule-modal.png` });

    const scheduleRes = page.waitForResponse((r) => r.url().includes('/api/screening/analytics/schedule') && r.request().method() === 'POST');
    await dlg.getByRole('button', { name: /Confirm & Invite/ }).click();
    const sres = await scheduleRes;
    const sbody = await sres.json().catch(() => ({}));
    console.log(`schedule -> HTTP ${sres.status()} ${JSON.stringify(sbody).slice(0, 300)}`);
    expect(sres.status(), JSON.stringify(sbody)).toBe(200);
    await expect(page.getByText('Zeko interview scheduled — invitation email sent.')).toBeVisible();

    const cancelBtn = drawer(page).getByRole('button', { name: 'Cancel Interview' });
    await expect(cancelBtn).toBeVisible({ timeout: 30_000 });
    if (SHOT) await page.screenshot({ path: `${SHOT}/3-scheduled.png` });

    // Leave time to inspect the booking at Zeko from outside (verify script).
    if (process.env.ZEKO_LIVE_PAUSE_MS) await page.waitForTimeout(Number(process.env.ZEKO_LIVE_PAUSE_MS));

    // --- Cancel ---------------------------------------------------------------
    await cancelBtn.click();
    const cdlg = modal(page, 'Confirm Cancel Interview');
    await expect(cdlg).toBeVisible();
    await cdlg.locator('textarea').fill('Zeko API v2 migration test');
    const cancelRes = page.waitForResponse((r) => r.url().includes('/api/screening/analytics/cancel') && r.request().method() === 'POST');
    await cdlg.getByRole('button', { name: 'Yes, Cancel Interview' }).click();
    const cres = await cancelRes;
    const cbody = await cres.json().catch(() => ({}));
    console.log(`cancel -> HTTP ${cres.status()} ${JSON.stringify(cbody).slice(0, 300)}`);
    expect(cres.status(), JSON.stringify(cbody)).toBe(200);
    await expect(page.getByText('Zeko interview cancelled — candidate notified by email.')).toBeVisible();
    await expect(drawer(page).getByRole('button', { name: 'Schedule Interview' })).toBeVisible({ timeout: 30_000 });
    if (SHOT) await page.screenshot({ path: `${SHOT}/4-cancelled.png` });
  });
});
