import { NextResponse, type NextRequest } from "next/server";
import { accessCookie, authOrigin, refreshCookie, resolveSession, setSession } from "./lib/auth-server";

export async function proxy(request: NextRequest) {
  try {
    const { token, session } = await resolveSession(request);
    if (!token) return NextResponse.redirect(new URL("/login", authOrigin(request)));
    if (session) {
      request.cookies.set(accessCookie, session.access_token);
      request.cookies.set(refreshCookie, session.refresh_token);
    }
    const response = NextResponse.next({ request });
    response.headers.set("Cache-Control", "private, no-store");
    return session ? setSession(response, session) : response;
  } catch {
    return new NextResponse("Authentication service is temporarily unavailable.", { status: 503 });
  }
}

export const config = { matcher: ["/workspace/:path*"] };
