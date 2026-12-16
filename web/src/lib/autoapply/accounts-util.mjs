/**
 * accounts-util.mjs: pure helpers for site accounts that auto-apply creates
 * (local fork addition). Plain .mjs so `node --test` can import it.
 */

/** The site an account belongs to: the host without "www.". */
export function siteOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export const CREATE_LINK = /^(create (an |your |a new )?(candidate )?account|create one|sign ?up( now| here)?|register( now| here)?|new (user|candidate|applicant)\??( register| sign ?up| create.*)?|(i )?don'?t have an account.*|first time (here|user|applying).*|join( now)?)$/i;
export const SIGNUP_BUTTON = /^(create (an |my |your )?(candidate )?account|sign ?up|register|create|join|continue|next|submit)$/i;
export const SIGNIN_BUTTON = /^(sign ?in|log ?in|continue|next|submit)$/i;
export const FORGOT_LINK = /forgot (your )?(password|pwd)|reset (your )?password|can'?t sign in|trouble signing in/i;

/**
 * What kind of account page this is, from a snapshot of its visible controls:
 *   { passwords, emails, otherInputs, text, buttons }
 * → "signup" | "signin" | "email-first" | "none"
 */
export function authKind(snap) {
  const text = String(snap.text || "").slice(0, 4000);
  const buttons = (snap.buttons || []).map((b) => String(b).trim());
  const signupWords = /create (an |your |a )?(candidate )?account|sign ?up|register|new (user|candidate)|confirm (your )?password|re-?enter (your )?password|verify password|password (must|should) (contain|be|have)/i;
  if (snap.passwords >= 2) return "signup";
  if (snap.passwords === 1) {
    const signupButton = buttons.some((b) => /^(create (an |my |your )?(candidate )?account|sign ?up|register|join)$/i.test(b));
    const signinButton = buttons.some((b) => /^(sign ?in|log ?in)$/i.test(b));
    if (signupButton && !signinButton) return "signup";
    if (!signinButton && signupWords.test(text) && !/sign ?in|log ?in/i.test(text.slice(0, 400))) return "signup";
    return "signin";
  }
  // Email first, then a password page (common on newer ATS sign-in screens).
  if (snap.emails >= 1 && snap.otherInputs <= 1 && /\b(sign ?in|log ?in|create (an )?account|sign ?up)\b/i.test(text) && buttons.some((b) => /^(continue|next|sign ?in|log ?in)$/i.test(b))) return "email-first";
  return "none";
}

/** What an account input is for, from its type / label / name. */
export function inputRole(inp) {
  const t = String(inp.type || "").toLowerCase();
  const l = String(inp.label || "").toLowerCase();
  if (t === "password") return /confirm|re-?enter|repeat|again|verify|retype/.test(l) ? "password2" : "password";
  if (t === "checkbox") return /terms|privacy|agree|accept|consent|policy|conditions/.test(l) ? "terms" : "checkbox";
  if (t === "email" || /e-?mail/.test(l)) return /confirm|re-?enter|repeat|again|verify|retype/.test(l) ? "email2" : "email";
  if (/user ?name|user ?id|login( id)?|sign.?in (name|id)/.test(l)) return "username";
  if (/first|given|forename/.test(l) && /name/.test(l)) return "first";
  if (/last|family|surname/.test(l)) return "last";
  if (/full name|^name$|your name/.test(l)) return "name";
  if (t === "tel" || /phone|mobile|cell/.test(l)) return "phone";
  return "other";
}
