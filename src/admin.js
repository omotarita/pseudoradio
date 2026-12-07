// Admin sign-in by emailed link (sent through Resend). No passwords.
// 1. An allowed email asks for a link. We store only a hash of the one-time token, valid for 15 minutes.
// 2. Opening the link shows a button; pressing it uses the token up and sets a 30-day cookie (also stored hashed).
// 3. The Worker treats a request with a valid cookie, for an address still on ADMIN_EMAILS, as an admin.
import { one, run } from "./db.js";

export const LINK_MINUTES = 15;
export const SESSION_DAYS = 30;
export const COOKIE = "pr_admin";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const hash = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

// ADMIN_EMAILS is a comma-separated list. Each entry is an address, optionally followed by =Name.
const entries = (env) =>
  String(env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)
    .map((e) => {
      const i = e.indexOf("=");
      return { email: (i < 0 ? e : e.slice(0, i)).trim().toLowerCase(), name: i < 0 ? "" : e.slice(i + 1).trim() };
    });
export const allowedEmails = (env) => entries(env).map((e) => e.email);
export const isAllowed = (env, email) => !!email && allowedEmails(env).includes(String(email).toLowerCase());
/** The display name set for an admin address, or "". */
export const adminName = (env, email) => entries(env).find((e) => e.email === String(email || "").toLowerCase())?.name || "";

/** The signed-in admin's email, or null. */
export async function adminEmail(request, env, db, nowMs = Date.now()) {
  if (env.DEV_ADMIN_EMAIL) return env.DEV_ADMIN_EMAIL.toLowerCase(); // local development only (.dev.vars)
  const token = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(request.headers.get("cookie") || "")?.[1];
  if (!token) return null;
  const s = await one(db, "select email from admin_sessions where hash = ? and expires > ?", await hash(token), nowMs);
  return s && isAllowed(env, s.email) ? s.email : null; // taking an address off ADMIN_EMAILS ends its sessions
}

/** Emails a one-time sign-in link. Throws if Resend refuses. */
export async function sendLink({ db, env, email, origin, fetchFn = fetch, nowMs = Date.now() }) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error("RESEND_API_KEY or MAIL_FROM is not set");
  const token = randomToken();
  await run(db, "delete from admin_tokens where expires < ?", nowMs);
  await run(db, "insert into admin_tokens (hash, email, expires) values (?, ?, ?)", await hash(token), email, nowMs + LINK_MINUTES * 60000);
  const link = `${origin}/admin/verify?token=${token}`;
  const r = await fetchFn("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [email],
      subject: "Your pseudoradio sign-in link",
      text: `Sign in to pseudoradio:\n\n${link}\n\nThe link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
      html: `<p>Sign in to pseudoradio:</p><p><a href="${link}">${link}</a></p><p>The link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.</p>`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Resend answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

/** Uses a link up (once only) and returns a new session token, or null if the link is unknown, used or expired. */
export async function redeem({ db, env, token, nowMs = Date.now() }) {
  const t = await one(db, "delete from admin_tokens where hash = ? and expires > ? returning email", await hash(token), nowMs);
  if (!t || !isAllowed(env, t.email)) return null;
  const session = randomToken();
  await run(db, "delete from admin_sessions where expires < ?", nowMs);
  await run(db, "insert into admin_sessions (hash, email, expires) values (?, ?, ?)", await hash(session), t.email, nowMs + SESSION_DAYS * 864e5);
  return session;
}

export const endSession = async (db, token) => run(db, "delete from admin_sessions where hash = ?", await hash(token));

export const cookieHeader = (token, secure, clear = false) =>
  `${COOKIE}=${clear ? "" : token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;