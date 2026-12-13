import { createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { authEnabled } from "@/lib/environment";
import { callbackPath, emailLinkType, linkFailure } from "@/lib/auth-links";
import { accessCookie, authJSON, authOrigin, clearSession, completeEmailSession, emailLinkCookie, hasRecoverySession, resolveSession, sessionOf, setEmailLink, setSession, setVerifier, supabaseAuth } from "@/lib/auth-server";

export async function GET(request: NextRequest) {
  try {
    const current = request.cookies.get(accessCookie)?.value;
    if (current) return authJSON({ session: { access_token: current } });
    const { token, session } = await resolveSession(request);
    if (!token || !session) return authJSON({ session: null });
    return setSession(authJSON({ session: { access_token: token } }), session);
  } catch { return authJSON({ message: "Authentication service is temporarily unavailable." }, 503); }
}

export async function POST(request: NextRequest) {
  if (!authEnabled) return authJSON({ message: "Authentication is unavailable." }, 503);
  const origin = authOrigin(request);
  if (request.headers.get("origin") !== origin) return authJSON({ message: "Invalid request origin." }, 403);
  const values = await request.json().catch(() => null);
  if (!values || typeof values !== "object") return authJSON({ message: "Invalid request." }, 400);
  const { action } = values;
  const email = typeof values.email === "string" ? values.email.trim().toLowerCase() : "";
  const password = typeof values.password === "string" ? values.password : "";
  const invalidEmail = email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (["login", "forgot", "register", "resend"].includes(action) && invalidEmail) return authJSON({ message: "Enter a valid email address." }, 400);
  if (["login", "register", "reset"].includes(action) && (password.length > 256 || password.length < (action === "login" ? 1 : 8))) {
    return authJSON({ message: "Enter a valid password." }, 400);
  }
  try {
    if (action === "logout") {
      const current = request.cookies.get(accessCookie)?.value;
      if (current) await supabaseAuth("/logout", { method: "POST", bearer: current }).catch(() => undefined);
      return clearSession(authJSON({ session: null }));
    }
    if (action === "reset") {
      const token = request.cookies.get(accessCookie)?.value;
      if (!token || !hasRecoverySession(request, token)) return authJSON({ message: "Open a valid password reset link first, or request a new one." }, 401);
      const result = await supabaseAuth("/user", { method: "PUT", bearer: token, body: { password } });
      if (!result.ok) return authJSON({ message: result.errorCode === "same_password" ? "Choose a password different from your current password." : "The password could not be updated. Request a new reset link if your session expired." }, 400);
      await supabaseAuth("/logout", { method: "POST", bearer: token }).catch(() => undefined);
      return clearSession(authJSON({ destination: "/login?callback=password-updated" }));
    }
    if (action === "login") {
      const result = await supabaseAuth("/token?grant_type=password", { method: "POST", body: { email, password } });
      const session = result.ok ? sessionOf(result.data) : undefined;
      if (!session) return authJSON({ message: result.status === 429 ? "Too many attempts. Try again later." : "Check your email, password, and account confirmation." }, result.status === 429 ? 429 : 401);
      return setSession(authJSON({ session: { access_token: session.access_token } }), session);
    }
    if (action === "confirm") {
      const [type, token] = (request.cookies.get(emailLinkCookie)?.value ?? "").split(".");
      const flow = emailLinkType(type);
      if (!flow || !token || !/^[\w-]{16,256}$/.test(token)) {
        const requestedFlow = values.flow === "recovery" ? "recovery" : "signup";
        return setEmailLink(authJSON({ destination: callbackPath(requestedFlow, "expired") }));
      }
      const result = await supabaseAuth("/verify", { method: "POST", body: { type, token_hash: token } });
      const session = result.ok ? sessionOf(result.data) : undefined;
      if (session) return completeEmailSession(authJSON({ destination: flow === "recovery" ? "/reset-password" : "/workspace" }), session, flow);
      if (result.status >= 500) return authJSON({ message: "Authentication is temporarily unavailable. Try again shortly." }, 503);
      return setEmailLink(authJSON({ destination: callbackPath(flow, linkFailure(result.errorCode, result.data.error) ?? "invalid") }));
    }
    if (action === "register" || action === "forgot" || action === "resend") {
      const verifier = randomBytes(48).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const flow = action === "forgot" ? "recovery" : "signup";
      const callback = origin + "/auth/callback" + (flow === "recovery" ? "?next=/reset-password" : "");
      const endpoint = action === "forgot" ? "/recover" : action === "resend" ? "/resend" : "/signup";
      const details = action === "register" ? { password } : action === "resend" ? { type: "signup" } : {};
      const body = { email, ...details, code_challenge: challenge, code_challenge_method: "s256" };
      const result = await supabaseAuth(endpoint + "?redirect_to=" + encodeURIComponent(callback), { method: "POST", body });
      if (result.status === 429) return authJSON({ message: "Please wait before requesting another email." }, 429);
      if (result.status >= 500) return authJSON({ message: "The email service is temporarily unavailable. Please try again." }, 503);
      const hiddenAccountState = ["user_already_exists", "email_exists", "user_not_found", "email_already_confirmed"].includes(result.errorCode);
      if (!result.ok && !hiddenAccountState) {
        const message = result.errorCode === "weak_password" ? "Choose a stronger password and try again." : "The request could not be completed. Please check your details and try again.";
        return authJSON({ message }, 400);
      }
      const response = authJSON({ session: null });
      // Preserve an outstanding verifier when Supabase declines a duplicate signup or resend.
      const identities = result.data.identities;
      const duplicate = action === "register" && Array.isArray(identities) && identities.length === 0;
      return result.ok && !duplicate ? setVerifier(response, flow, verifier) : response;
    }
    return authJSON({ message: "Unknown authentication action." }, 400);
  } catch { return authJSON({ message: "Authentication service is temporarily unavailable." }, 503); }
}
