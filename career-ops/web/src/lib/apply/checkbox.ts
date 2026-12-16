/**
 * checkbox.ts: tick or untick a checkbox reliably (local fork addition).
 *
 * Many forms hide the real <input type=checkbox> and draw their own box
 * (Oracle Cloud, Workday, custom React). setChecked() then waits for a visible
 * element and times out, and clicking the middle of the label often hits a link
 * inside it ("I agree with the terms and conditions") and opens that instead.
 * Order: native setChecked → the input's own click() (fires the framework's
 * click/change handlers) → the label's left edge (the drawn box, away from
 * links). Every step is verified by reading the box back.
 */
import type { Frame, Locator, Page } from "playwright-core";

const cssAttr = (s: string) => s.replace(/["\\]/g, "\\$&");

export async function setCheckbox(frame: Frame | Page, box: Locator, want: boolean): Promise<boolean> {
  const state = () => box.isChecked({ timeout: 1500 }).catch(() => null);
  if ((await state()) === want) return true;

  // 1) Visible native checkbox.
  if (await box.isVisible().catch(() => false)) {
    await box.setChecked(want, { timeout: 2500 }).catch(() => {});
    if ((await state()) === want) return true;
  }

  // 2) The hidden input's own click(): toggles it and fires click/input/change,
  //    which Knockout / React / Angular bindings listen to.
  await box.evaluate((el) => (el as HTMLInputElement).click()).catch(() => {});
  if ((await state()) === want) return true;

  // 3) Click the drawn box: the label's left edge (the box sits there), never its middle.
  const id = await box.getAttribute("id").catch(() => null);
  const label = id ? frame.locator(`label[for="${cssAttr(id)}"]`).first() : box.locator("xpath=ancestor::label[1]");
  if (await label.count().catch(() => 0)) {
    const bb = await label.boundingBox().catch(() => null);
    if (bb) {
      await label.click({ position: { x: Math.min(8, bb.width / 2), y: bb.height / 2 }, timeout: 3000 }).catch(() => {});
      const page = "page" in frame ? frame.page() : frame;
      await page.keyboard.press("Escape").catch(() => {}); // in case a link's dialog opened anyway
      if ((await state()) === want) return true;
    }
  }

  // 4) Last resort: forced check, then read back.
  await (want ? box.check({ force: true, timeout: 2000 }) : box.uncheck({ force: true, timeout: 2000 })).catch(() => {});
  return (await state()) === want;
}
