/**
 * agent-util.mjs: the rules for the Claude-driven applier (agent-apply.ts)
 * (local fork addition). Pure, so `node --test` can check them.
 *
 * Claude chooses every step of an application; the code here decides what it
 * is allowed to do, whatever the page (or Claude) says.
 */

// Controls that are never clicked, whatever the AI says.
export const FORBIDDEN = /withdraw|delete|remove|sign ?out|log ?out|unsubscribe|cancel( application)?$|share|print|report (this )?job|apply with (linkedin|indeed|seek|glassdoor)|easy apply|accept all|allow all|save (this )?job|job alert|talent community|back to (search|jobs)/i;

// A control that sends the application. Only the "submit" action may click it.
export const SUBMIT_LIKE = /^(submit( my)?( application)?|send( my)? application|complete( my)? application|finish( application)?|confirm and submit|submit and apply|apply and submit|submit & apply)$/i;

export const ACTION_NAMES = ["fill", "select", "check", "click", "press", "upload", "password", "code", "verify_link", "wait", "submit", "need_you", "fail", "done"];
const NEEDS_ID = new Set(["fill", "select", "check", "click", "upload", "password", "submit"]);

/** @typedef {{ do: string, id?: string, value?: string, on?: boolean, key?: string, what?: "resume" | "cover_letter", text?: string, mode?: "new" | "saved", seconds?: number, question?: string, reason?: string }} AgentAction */

/**
 * Claude's reply → a clean action list. Unknown actions, missing ids and
 * non-string values are dropped, at most 30 actions per turn, and everything
 * after a terminal action (need_you / fail / done / submit) is cut off.
 * @returns {{ actions: AgentAction[], note: string, dropped: string[] }}
 */
export function cleanActions(raw) {
  const out = [];
  const dropped = [];
  const list = Array.isArray(raw?.actions) ? raw.actions : [];
  for (const a of list.slice(0, 30)) {
    const kind = String(a?.do ?? a?.action ?? "").toLowerCase();
    if (!ACTION_NAMES.includes(kind)) {
      dropped.push(`unknown action "${kind}"`);
      continue;
    }
    if (NEEDS_ID.has(kind) && !/^\d+-\d+$/.test(String(a.id ?? ""))) {
      dropped.push(`${kind}: missing or bad id`);
      continue;
    }
    /** @type {AgentAction} */
    const act = { do: kind, id: a.id != null ? String(a.id) : undefined };
    if (kind === "fill" || kind === "select") {
      if (a.value == null || typeof a.value === "object") {
        dropped.push(`${kind}: no value`);
        continue;
      }
      act.value = String(a.value).slice(0, 4000);
    }
    if (kind === "check") act.on = a.on !== false;
    if (kind === "press") act.key = String(a.key || "Enter").slice(0, 20);
    if (kind === "upload") {
      act.what = a.what === "cover_letter" ? "cover_letter" : "resume";
      if (a.text) act.text = String(a.text).slice(0, 6000);
    }
    if (kind === "password") act.mode = a.mode === "saved" ? "saved" : "new";
    if (kind === "wait") act.seconds = Math.min(10, Math.max(1, Number(a.seconds) || 3));
    if (kind === "need_you") act.question = String(a.question || a.reason || "an answer only you can give").slice(0, 300);
    if (kind === "fail") act.reason = String(a.reason || "the AI could not continue").slice(0, 300);
    out.push(act);
    if (["need_you", "fail", "done", "submit"].includes(kind)) break;
  }
  return { actions: out, note: String(raw?.note || "").slice(0, 160), dropped };
}

/** Labels of required text-like fields that are still empty (a submit would be refused). */
export function requiredEmpty(fields) {
  const blank = (v) => {
    const t = String(v ?? "").trim();
    return !t || /^(select|choose|please select|--)/i.test(t);
  };
  return (fields || [])
    .filter((f) => f.required && !f.disabled && ["text", "email", "tel", "number", "textarea", "select", "url", "date", "combobox"].includes(f.type) && blank(f.value))
    .map((f) => String(f.label || f.id).slice(0, 80));
}

/** Required file inputs with nothing attached. */
export function requiredFilesEmpty(fields) {
  return (fields || []).filter((f) => f.type === "file" && f.required && !f.hasFile).map((f) => String(f.label || f.id).slice(0, 80));
}

/** A short fingerprint of what the page shows, to notice a turn that changed nothing. */
export function signature(snap) {
  const f = (snap.fields || []).map((x) => `${x.label}=${x.value ?? ""}${x.checked ? "*" : ""}`).join("|");
  return `${snap.url}#${(snap.errors || []).join("|").slice(0, 300)}#${f.slice(0, 1500)}#${String(snap.text || "").slice(0, 300)}`;
}

/** Format a snapshot's fields and controls as the numbered lists Claude reads. */
export function formatFields(fields) {
  return fields
    .map((f) => {
      const bits = [`[${f.id}] ${f.type}`];
      if (f.group) bits.push(`in group "${f.group}"`);
      bits.push(`"${f.label}"`);
      if (f.required) bits.push("(required)");
      if (f.disabled) bits.push("(disabled)");
      if (f.invalid) bits.push("(marked invalid)");
      if (f.type === "checkbox" || f.type === "radio") bits.push(f.checked ? "[checked]" : "[unchecked]");
      else if (f.type === "file") bits.push(f.hasFile ? "[file attached]" : "[empty]");
      else bits.push(`= ${JSON.stringify(f.value ?? "")}`);
      if (f.options?.length) bits.push(`options: ${f.options.join(" | ")}`);
      return bits.join(" ");
    })
    .join("\n");
}

export function formatControls(controls) {
  return controls.map((c) => `[${c.id}] ${c.tag}${c.inPopup ? " (in popup)" : ""}${c.covered ? " (covered)" : ""}${c.disabled ? " (disabled)" : ""}: ${c.text}${c.href ? `  → ${c.href}` : ""}`).join("\n");
}
