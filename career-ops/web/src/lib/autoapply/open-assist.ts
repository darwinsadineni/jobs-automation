/**
 * open-assist.ts: open a job's application form, with the AI's help when the
 * scripted opener can't reach it (local fork addition). The AI clicks through
 * Apply / "apply manually" / popups (ai-assist.ts), then the form is read again.
 * A sign-in / create-account page in the way is handled by accounts.ts.
 */
import { openSession, getSession, finalizeDrivenSession, extractCurrent, isApplicationFormFn, closeSession } from "@/lib/apply/session";
import { aiAssist } from "./ai-assist";
import { liveAttach, liveStep } from "./live";
import { hasPasswordInput, passAccountWall } from "./accounts";

export async function openWithAssist(url: string, cliId: string, company = ""): ReturnType<typeof openSession> {
  let opened = await openSession(url, cliId, false, false, { keepLoginWall: true });
  if ("unsupported" in opened) return opened;
  const s = getSession(opened.id);
  if (!s) return opened;
  // Account wall: sign in / create the account, then read the page behind it.
  if (opened.loginWall || (await hasPasswordInput(s.page))) {
    liveAttach(s.page);
    liveStep("This site asks for an account first…");
    const problem = await passAccountWall(s.page, url, company || s.title || "");
    if (problem) {
      await closeSession(opened.id).catch(() => {});
      throw new Error(problem);
    }
    const done = await finalizeDrivenSession(opened.id, cliId).catch(() => null);
    if (done?.fields.length && !(await hasPasswordInput(s.page))) {
      liveStep(`Signed in; form found: ${done.fields.length} fields.`);
      return { ...opened, title: done.title || opened.title, fields: done.fields, issues: [...(opened.issues ?? []), ...done.issues], needsDrive: false, loginWall: false };
    }
    opened = { ...opened, fields: [], needsDrive: true, loginWall: false };
  }
  if (!opened.needsDrive && opened.fields.length) return opened;
  liveAttach(s.page);
  liveStep("The form isn't open yet; AI is finding the way to it…");
  const formIsOpen = async () => isApplicationFormFn((await extractCurrent(s.page, url)).form);
  await aiAssist(s.page, "open-form", { cliId, maxSteps: 4, check: formIsOpen, context: "The job page is open, but the application form is not showing yet." });
  // The AI's clicks can lead to a sign-in page too.
  if (await hasPasswordInput(s.page)) {
    const problem = await passAccountWall(s.page, url, company || s.title || "");
    if (problem) {
      await closeSession(opened.id).catch(() => {});
      throw new Error(problem);
    }
  }
  const done = await finalizeDrivenSession(opened.id, cliId).catch(() => null);
  if (!done || !done.fields.length) return opened;
  liveStep(`AI reached the form: ${done.fields.length} fields.`);
  return { ...opened, title: done.title || opened.title, fields: done.fields, issues: [...(opened.issues ?? []), ...done.issues], needsDrive: false };
}
