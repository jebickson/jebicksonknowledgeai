import { authEnabled } from "./environment";

type Result = { data: { session?: { access_token: string } | null; destination?: string }; error?: Error };
let pending: Promise<Result> | undefined;

async function call(action?: string, fields?: Record<string, string>): Promise<Result> {
  try {
    const response = await fetch("/auth/session", action ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...fields }),
      cache: "no-store",
    } : { cache: "no-store" });
    const data = await response.json();
    return response.ok ? { data } : { data: {}, error: new Error(data.message || "Authentication failed.") };
  } catch {
    return { data: {}, error: new Error("Could not connect to the authentication service.") };
  }
}

export function getAuth() {
  if (!authEnabled) return null;
  return {
    auth: {
      getSession() {
        pending ??= call().finally(() => { pending = undefined; });
        return pending;
      },
      signUp: ({ email, password }: { email: string; password: string }) => call("register", { email, password }),
      resendConfirmation: (email: string) => call("resend", { email }),
      signInWithPassword: ({ email, password }: { email: string; password: string }) => call("login", { email, password }),
      resetPasswordForEmail: (email: string) => call("forgot", { email }),
      confirmEmailLink: (flow: string) => call("confirm", { flow }),
      updateUser: ({ password }: { password: string }) => call("reset", { password }),
      signOut: () => call("logout"),
    },
  };
}
