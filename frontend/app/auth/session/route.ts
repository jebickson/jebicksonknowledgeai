import { createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { authEnabled } from "@/lib/environment";
import { accessCookie, authJSON, authOrigin, clearSession, resolveSession, sessionOf, setSession, setVerifier, supabaseAuth } from "@/lib/auth-server";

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
  const email = typeof values.email === "string" ? values.email.trim() : "";
  const password = typeof values.password === "string" ? values.password : "";
  const invalidEmail = email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (["login", "forgot", "register"].includes(action) && invalidEmail) return authJSON({ message: "Enter a valid email address." }, 400);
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
      const { token, session } = await resolveSession(request);
      if (!token) return authJSON({ message: "Open a valid password reset link first." }, 401);
      const result = await supabaseAuth("/user", { method: "PUT", bearer: token, body: { password } });
      if (!result.ok) return authJSON({ message: "The password could not be updated." }, 400);
      const response = authJSON({ session: { access_token: token } });
      return session ? setSession(response, session) : response;
    }
    if (action === "login") {
      const result = await supabaseAuth("/token?grant_type=password", { method: "POST", body: { email, password } });
      const session = result.ok ? sessionOf(result.data) : undefined;
      if (!session) return authJSON({ message: result.status === 429 ? "Too many attempts. Try again later." : "Check your email, password, and account confirmation." }, result.status === 429 ? 429 : 401);
      return setSession(authJSON({ session: { access_token: session.access_token } }), session);
    }
    if (action === "register" || action === "forgot") {
      const verifier = randomBytes(48).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const recovery = action === "forgot";
      const callback = origin + "/auth/callback" + (recovery ? "?next=/reset-password" : "");
      const body = { email, ...(recovery ? {} : { password }), code_challenge: challenge, code_challenge_method: "s256" };
      const result = await supabaseAuth((recovery ? "/recover" : "/signup") + "?redirect_to=" + encodeURIComponent(callback), { method: "POST", body });
      const session = result.ok ? sessionOf(result.data) : undefined;
      if (session) return setSession(authJSON({ session: { access_token: session.access_token } }), session);
      if (!result.ok && result.status === 429) return authJSON({ message: "Too many attempts. Try again later." }, 429);
      if (!result.ok && !recovery) return authJSON({ message: "The account could not be created. Try again or use password reset." }, 400);
      return setVerifier(authJSON({ session: null }), verifier);
    }
    return authJSON({ message: "Unknown authentication action." }, 400);
  } catch { return authJSON({ message: "Authentication service is temporarily unavailable." }, 503); }
}
