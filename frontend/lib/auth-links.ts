export type EmailFlow = "signup" | "recovery";
export type LinkFailure = "expired" | "browser" | "invalid" | "unavailable";

export function callbackFlow(params: Pick<URLSearchParams, "get">): EmailFlow {
  return params.get("type") === "recovery" || params.get("next") === "/reset-password" ? "recovery" : "signup";
}

export function emailLinkType(value: string | null): EmailFlow | undefined {
  if (value === "email" || value === "signup") return "signup";
  if (value === "recovery") return "recovery";
}

export function callbackPath(flow: EmailFlow, failure: LinkFailure) {
  return (flow === "recovery" ? "/forgot-password" : "/login") + "?callback=" + failure;
}

export function linkFailure(code: unknown, error?: unknown): LinkFailure | undefined {
  if (code === "otp_expired" || code === "flow_state_expired" || code === "flow_state_not_found") return "expired";
  if (typeof code === "string" && code || typeof error === "string" && error) return "invalid";
}

export function linkMessage(status?: string, recovery = false) {
  switch (status) {
    case "expired":
      return recovery ? "This password reset link has expired or was already used. Request a new reset link below." :
        "This confirmation link has expired or was already used. Resend the confirmation email below, or log in if you already confirmed your address.";
    case "browser":
      return recovery ? "Open this password reset link in the browser that requested it, or request a new reset link below." :
        "Open this confirmation link in the browser that requested it, or resend the confirmation email below.";
    case "unavailable": return "Authentication is temporarily unavailable. Try opening the email link again.";
    case "invalid":
    case "failed":
      return recovery ? "This password reset link is invalid. Request a new reset link below." :
        "This confirmation link is invalid. Resend the confirmation email below, or log in if you already confirmed your address.";
  }
}
