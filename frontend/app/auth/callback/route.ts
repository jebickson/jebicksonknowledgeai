import { NextResponse, type NextRequest } from "next/server";
import { authOrigin, sessionOf, setSession, setVerifier, supabaseAuth, verifierCookie } from "@/lib/auth-server";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const recovery = request.nextUrl.searchParams.get("next") === "/reset-password";
  const verifier = request.cookies.get(verifierCookie)?.value;
  if (code && verifier) {
    try {
      const result = await supabaseAuth("/token?grant_type=pkce", { method: "POST", body: { auth_code: code, code_verifier: verifier } });
      const session = result.ok ? sessionOf(result.data) : undefined;
      if (session) {
        const response = NextResponse.redirect(new URL(recovery ? "/reset-password" : "/workspace", authOrigin(request)));
        setVerifier(response, "");
        return setSession(response, session);
      }
    } catch { /* The login page lets the user retry the email flow. */ }
  }
  return NextResponse.redirect(new URL((recovery ? "/forgot-password" : "/login") + "?callback=failed", authOrigin(request)));
}
