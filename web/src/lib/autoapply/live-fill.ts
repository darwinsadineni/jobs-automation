/**
 * live-fill.ts: dropdown handling (local fork addition).
 *  - harvestOptions: open every searchable dropdown and read its REAL options,
 *    so the AI chooses from what the form actually offers.
 *  - fixEmptyDropdowns: select the intended option in each dropdown that has
 *    nothing selected; whatever can't be matched is handed to the AI (aiPick)
 *    together with the visible options, and its exact choice is clicked.
 * Never presses Enter.
 */
import type { Frame, Page } from "playwright-core";
import type { ApplyField } from "@/lib/apply/extract";
import { normOption, pickOption, questionFor } from "./questionnaire.mjs";

const MENU = '.select__menu .select__option, .select__menu-list [role="option"], [role="listbox"] [role="option"], [class*="menu" i] [role="option"]';

/** In-page: the selected value of a react-select style combobox ("" when only
 *  typed search text or a placeholder is showing). The container is the
 *  closest ancestor holding just this one input, so a neighbour's value is
 *  never read by mistake. */
export function comboValue(el: Element): string {
  const txt = (e: Element | null) => ((e && e.textContent) || "").replace(/\s+/g, " ").trim();
  let box: Element = el;
  while (box.parentElement && box.parentElement !== document.body && box.parentElement.querySelectorAll("input").length <= 1) box = box.parentElement;
  const single = box.querySelector('[class*="single-value" i], [class*="singleValue" i]');
  if (single) return txt(single);
  return Array.from(box.querySelectorAll('[class*="multi-value__label" i]'))
    .map((e) => txt(e))
    .filter(Boolean)
    .join(", ");
}

async function selectedValue(frame: Frame, id: string): Promise<string> {
  return frame
    .locator(`[data-co-field="${id}"]`)
    .first()
    .evaluate(comboValue)
    .then((v) => String(v ?? ""))
    .catch(() => "");
}

const AGREE = /acknowledg|agree|accept|i (have )?(read|review)|confirm|consent|understand|^yes\b/i;

type Loc = ReturnType<Frame["locator"]>;

/** Selector for THIS dropdown's options (aria-controls), never another open menu. */
async function menuSel(frame: Frame, loc: Loc): Promise<string> {
  const ctl = (await loc.getAttribute("aria-controls").catch(() => null)) || (await loc.getAttribute("aria-owns").catch(() => null));
  if (ctl) {
    const byRole = `[id="${ctl}"] [role="option"]`;
    if (await frame.locator(byRole).count().catch(() => 0)) return byRole;
    const byClass = `[id="${ctl}"] [class*="__option" i]`;
    if (await frame.locator(byClass).count().catch(() => 0)) return byClass;
  }
  // No usable aria-controls: the menu lives inside this dropdown's own
  // container (the ancestor holding only this input). Tag it and scope to it,
  // so a hidden list elsewhere (phone country codes) is never read.
  const tag = await loc
    .evaluate((el) => {
      let box: Element = el;
      while (box.parentElement && box.parentElement !== document.body && box.parentElement.querySelectorAll("input").length <= 1) box = box.parentElement;
      const t = "m" + Math.random().toString(36).slice(2, 8);
      box.setAttribute("data-co-menu", t);
      return t;
    })
    .catch(() => null);
  if (!tag) return MENU;
  const scoped = `[data-co-menu="${tag}"] [role="option"]`;
  if (await frame.locator(scoped).count().catch(() => 0)) return scoped;
  const scopedClass = `[data-co-menu="${tag}"] [class*="__option" i]`;
  if (await frame.locator(scopedClass).count().catch(() => 0)) return scopedClass;
  return MENU; // menu portaled elsewhere: readMenu keeps only visible options
}

async function readMenu(frame: Frame, loc: Loc): Promise<{ options: Loc; texts: string[] }> {
  const options = frame.locator(await menuSel(frame, loc)).filter({ visible: true });
  const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
  return { options, texts };
}

const NO_OPTIONS = /^(no options|no results|loading|type to search|start typing)/i;
const isCombo = (f: ApplyField) => !!f.combobox && !/\b(location|city)\b/i.test(f.label || "");

/** Open the dropdown, optionally type a search, return its menu. */
async function openMenu(page: Page, frame: Frame, loc: Loc, search?: string) {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.fill("").catch(() => {});
  await loc.click();
  await page.waitForTimeout(450);
  if (search) {
    await loc.fill(search.slice(0, 40)).catch(() => {});
    await page.waitForTimeout(1300);
  }
  return readMenu(frame, loc);
}

/** Read the real options of every searchable dropdown that came without any,
 *  and store them on the field (f.options). Search-as-you-type lists that show
 *  nothing until typed are left without options. */
export async function harvestOptions(page: Page, frame: Frame, fields: ApplyField[]): Promise<number> {
  let n = 0;
  for (const f of fields) {
    if (!isCombo(f) || f.options?.length) continue;
    const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
    try {
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await loc.click({ timeout: 3000 });
      await page.waitForTimeout(400);
      const { texts } = await readMenu(frame, loc);
      const real = texts.filter((t) => t && !NO_OPTIONS.test(t));
      if (real.length) {
        f.options = real.slice(0, 120);
        n++;
      }
    } catch {
      /* leave it */
    } finally {
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
  return n;
}

function closest(texts: string[], want: string, f: ApplyField): string | null {
  let choice = pickOption(texts.filter((t) => t && !NO_OPTIONS.test(t)), want, questionFor(f.label) ?? undefined);
  if (!choice && /^(yes|true|agree|i agree)$/i.test(want.trim())) choice = texts.find((t) => AGREE.test(t) && !/\b(not|don't|do not|decline)\b/i.test(t)) ?? null;
  if (!choice) {
    const w = normOption(want);
    choice = texts.find((t) => normOption(t) === w) ?? null;
  }
  return choice;
}

async function clickChoice(page: Page, frame: Frame, f: ApplyField, choice: string, search?: string): Promise<boolean> {
  const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
  let { options, texts } = await openMenu(page, frame, loc);
  const c = normOption(choice);
  let idx = texts.findIndex((t) => normOption(t) === c);
  if (idx < 0) {
    ({ options, texts } = await openMenu(page, frame, loc, search || choice));
    idx = texts.findIndex((t) => normOption(t) === c);
    if (idx < 0) idx = texts.findIndex((t) => t && !NO_OPTIONS.test(t) && normOption(t).includes(c));
  }
  if (idx < 0) {
    await page.keyboard.press("Escape").catch(() => {});
    return false;
  }
  await options.nth(idx).click();
  await page.waitForTimeout(250);
  return !!(await selectedValue(frame, f.id));
}

export type DropdownAsk = { id: string; label: string; want: string; options: string[] };
/** AI chooser: returns, per field id, the EXACT option text to select (or, for
 *  a search-as-you-type list with no options shown, a search term). */
export type AiPick = (items: DropdownAsk[]) => Promise<Record<string, string>>;

/** @returns labels still unresolved */
export async function fixEmptyDropdowns(page: Page, frame: Frame, fields: ApplyField[], answers: Record<string, string>, aiPick?: AiPick): Promise<string[]> {
  const unresolved: string[] = [];
  const ask: (DropdownAsk & { f: ApplyField })[] = [];
  for (const f of fields) {
    if (!isCombo(f)) continue;
    if (await selectedValue(frame, f.id)) continue;
    const want = answers[f.id] || "";
    if (!want && !f.required) continue;
    const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
    try {
      let { options, texts } = await openMenu(page, frame, loc);
      let choice = want ? closest(texts, want, f) : null;
      if (!choice && want && !/^(yes|no|true|false)$/i.test(want.trim())) {
        // Search-as-you-type lists (schools, degrees, disciplines).
        ({ options, texts } = await openMenu(page, frame, loc, want));
        choice = closest(texts, want, f) ?? texts.find((t) => t && !NO_OPTIONS.test(t) && normOption(t).includes(normOption(want))) ?? null;
      }
      const idx = choice ? texts.indexOf(choice) : -1;
      if (idx >= 0) {
        await options.nth(idx).click();
        await page.waitForTimeout(250);
        if (await selectedValue(frame, f.id)) {
          answers[f.id] = choice!;
          continue;
        }
      } else {
        await page.keyboard.press("Escape").catch(() => {});
      }
      const real = texts.filter((t) => t && !NO_OPTIONS.test(t));
      ask.push({ f, id: f.id, label: f.label, want, options: real.length ? real.slice(0, 120) : f.options?.slice(0, 120) || [] });
    } catch (e) {
      unresolved.push(`${f.label}: ${(e as Error).message.slice(0, 60)}`);
    }
  }
  if (ask.length && aiPick) {
    const picks = await aiPick(ask.map(({ f: _f, ...rest }) => rest));
    for (const a of ask) {
      const choice = String(picks[a.id] ?? "").trim();
      if (choice && (await clickChoice(page, frame, a.f, choice).catch(() => false))) {
        answers[a.id] = choice;
        continue;
      }
      unresolved.push(`${a.label} (wanted "${a.want || "?"}"${choice ? `, AI chose "${choice}"` : ""}; options: ${a.options.slice(0, 6).join(", ")})`);
    }
  } else {
    for (const a of ask) unresolved.push(`${a.label} (no option like "${a.want}"; options: ${a.options.slice(0, 6).join(", ")})`);
  }
  return unresolved;
}
