import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authEnabled, supabaseKey, supabaseUrl } from "./environment";
import type { EmailFlow } from "./auth-links";

export const accessCookie = "jebi-access";
export const refreshCookie = "jebi-refresh";
export const verifierCookie = "jebi-pkce";
const recoveryVerifierCookie = "jebi-recovery-pkce";
export const emailLinkCookie = "jebi-email-link";
const recoveryCookie = "jebi-password-recovery";
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};
export type Session = { access_token: string; refresh_token: string; expires_in: number };

export function authOrigin(request: NextRequest) {
  if (process.env.AUTH_ORIGIN) return new URL(process.env.AUTH_ORIGIN).origin;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const protocol = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http:" : "https:";
  return new URL(protocol + "//" + host).origin;
}

export function authJSON(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function supabaseAuth(endpoint: string, options: { method?: string; body?: Record<string, unknown>; bearer?: string } = {}) {
  if (!authEnabled) throw new Error("Authentication is unavailable.");
  const headers = new Headers({ apikey: supabaseKey!, "Content-Type": "application/json", "X-Supabase-Api-Version": "2024-01-01" });
  if (options.bearer) headers.set("Authorization", "Bearer " + options.bearer);
  const response = await fetch(supabaseUrl!.replace(/\/$/, "") + "/auth/v1" + endpoint, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await response.json().catch(() => null)) ?? {};
  const errorCode = typeof data.code === "string" ? data.code : data.error_code;
  return { ok: response.ok, status: response.status, data, errorCode };
}

export function sessionOf(data: Record<string, unknown>): Session | undefined {
  if (typeof data.access_token === "string" && typeof data.refresh_token === "string" && typeof data.expires_in === "number") {
    return { access_token: data.access_token, refresh_token: data.refresh_token, expires_in: data.expires_in };
  }
}

export function setSession(response: NextResponse, session: Session) {
  response.cookies.set(accessCookie, session.access_token, { ...cookieOptions, maxAge: Math.max(1, session.expires_in) });
  response.cookies.set(refreshCookie, session.refresh_token, { ...cookieOptions, maxAge: 60 * 60 * 24 * 30 });
  response.cookies.set(recoveryCookie, "", { ...cookieOptions, maxAge: 0 });
  return response;
}

export function clearSession(response: NextResponse) {
  for (const name of [accessCookie, refreshCookie, verifierCookie, recoveryVerifierCookie, recoveryCookie]) response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
  setEmailLink(response);
  return response;
}

function verifierName(flow: EmailFlow) {
  return flow === "recovery" ? recoveryVerifierCookie : verifierCookie;
}

export function getVerifier(request: NextRequest, flow: EmailFlow) {
  return request.cookies.get(verifierName(flow))?.value;
}

export function setVerifier(response: NextResponse, flow: EmailFlow, verifier = "") {
  response.cookies.set(verifierName(flow), verifier, { ...cookieOptions, maxAge: verifier ? 60 * 60 : 0 });
  return response;
}

export function setEmailLink(response: NextResponse, value = "") {
  response.cookies.set(emailLinkCookie, value, { ...cookieOptions, path: "/auth", maxAge: value ? 600 : 0 });
  return response;
}

function recoveryProof(token: string) {
  return createHash("sha256").update(token).digest("base64url");
}

export function hasRecoverySession(request: NextRequest, token: string) {
  return request.cookies.get(recoveryCookie)?.value === recoveryProof(token);
}

export function completeEmailSession(response: NextResponse, session: Session, flow: EmailFlow) {
  setSession(response, session);
  setVerifier(response, flow);
  setEmailLink(response);
  if (flow === "recovery") {
    response.cookies.set(recoveryCookie, recoveryProof(session.access_token), { ...cookieOptions, maxAge: 600 });
  }
  return response;
}

export async function resolveSession(request: NextRequest) {
  if (!authEnabled) return {};
  const current = request.cookies.get(accessCookie)?.value;
  if (current) {
    const user = await supabaseAuth("/user", { bearer: current });
    if (user.ok && user.data.id) return { token: current };
    if (user.status >= 500) throw new Error("Authentication service is temporarily unavailable.");
  }
  const refresh = request.cookies.get(refreshCookie)?.value;
  if (!refresh) return {};
  const result = await supabaseAuth("/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: refresh } });
  const session = result.ok ? sessionOf(result.data) : undefined;
  if (session) return { token: session.access_token, session };
  if (result.status >= 500) throw new Error("Authentication service is temporarily unavailable.");
  return {};
}
