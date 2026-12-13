import { NextResponse, type NextRequest } from "next/server";
import { callbackFlow, callbackPath, emailLinkType, linkFailure, type LinkFailure } from "@/lib/auth-links";
import { authOrigin, completeEmailSession, getVerifier, sessionOf, setEmailLink, supabaseAuth } from "@/lib/auth-server";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const origin = authOrigin(request);
  const flow = callbackFlow(params);
  const redirect = (path: string) => NextResponse.redirect(new URL(path, origin), {
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  const fail = (reason: LinkFailure) => redirect(callbackPath(flow, reason));

  const providerFailure = linkFailure(params.get("error_code"), params.get("error"));
  if (providerFailure) return fail(providerFailure);

  const token = params.get("token_hash");
  const type = params.get("type");
  if (token) {
    if (!emailLinkType(type) || !/^[\w-]{16,256}$/.test(token)) return fail("invalid");
    // GET stores the link without consuming it. The user verifies it with a same-origin POST.
    return setEmailLink(redirect("/auth/confirm"), type + "." + token);
  }

  const code = params.get("code");
  if (!code || code.length > 256) return fail("invalid");
  const verifier = getVerifier(request, flow);
  if (!verifier) return fail("browser");

  try {
    const result = await supabaseAuth("/token?grant_type=pkce", { method: "POST", body: { auth_code: code, code_verifier: verifier } });
    const session = result.ok ? sessionOf(result.data) : undefined;
    if (session) return completeEmailSession(redirect(flow === "recovery" ? "/reset-password" : "/workspace"), session, flow);
    return fail(result.status >= 500 ? "unavailable" : linkFailure(result.errorCode, result.data.error) ?? "invalid");
  } catch {
    return fail("unavailable");
  }
}
