"use client";

import Link from "next/link";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Sparkles } from "lucide-react";
import { Brand } from "./brand";
import { Button } from "./ui/button";
import { getAuth } from "@/lib/auth-client";
import { linkMessage, type EmailFlow } from "@/lib/auth-links";
import { authEnabled } from "@/lib/environment";

const configurations = {
  login: { title: "Welcome back.", text: "Sign in to your knowledge workspace.", button: "Log in" },
  register: { title: "Create your account.", text: "Start a workspace for your team’s documents and research.", button: "Create account" },
  forgot: { title: "Reset your password.", text: "We’ll email you a link to choose a new password.", button: "Send reset link" },
  reset: { title: "Choose a new password.", text: "Use at least eight characters.", button: "Update password" },
  confirm: { title: "Confirm your email.", text: "Continue to verify the link you received.", button: "Confirm email" },
};

const subscribeToHydration = () => () => {};
const hydrated = () => true;
const serverRendered = () => false;

export function AuthPage({ mode, callback, flow = "signup" }: { mode: keyof typeof configurations; callback?: string; flow?: EmailFlow }) {
  const state = mode === "confirm" && flow === "recovery" ?
    { title: "Confirm password reset.", text: "Continue to verify the reset link you received.", button: "Continue to password reset" } : configurations[mode];
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const ready = useSyncExternalStore(subscribeToHydration, hydrated, serverRendered);
  const canResend = mode === "register" || mode === "login";
  const callbackError = dismissed ? undefined : linkMessage(callback, mode === "forgot");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setDismissed(true);
    setPending(true);
    setError("");
    setNotice("");
    const values = new FormData(event.currentTarget);
    const email = String(values.get("email") || "").trim();
    const password = String(values.get("password") || "");
    const auth = getAuth();
    const resend = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "resend";
    try {
      if (!auth) throw new Error("Authentication is unavailable. You can explore the public demo.");
      if (resend && canResend) {
        const { error } = await auth.auth.resendConfirmation(email);
        if (error) throw error;
        setNotice("If this address has a pending registration, a new confirmation email will arrive shortly.");
        return;
      }
      if (mode === "register") {
        const { error } = await auth.auth.signUp({ email, password });
        if (error) throw error;
        setNotice("Check your email for the confirmation link. If you already confirmed your address, log in.");
        return;
      } else if (mode === "forgot") {
        const { error } = await auth.auth.resetPasswordForEmail(email);
        if (error) throw error;
        setNotice("If the address is registered, a password reset link will arrive shortly.");
        return;
      } else if (mode === "reset" || mode === "confirm") {
        const { data, error } = await (mode === "reset" ? auth.auth.updateUser({ password }) : auth.auth.confirmEmailLink(flow));
        if (error) throw error;
        if (!data.destination) throw new Error("The authentication request could not be completed.");
        window.location.replace(data.destination);
        return;
      } else {
        const { error } = await auth.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
      // Full navigation lets the protected route read the newly issued session cookies.
      window.location.replace("/workspace");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Authentication failed.");
    } finally {
      setPending(false);
    }
  }

  return <main className="auth-layout">
    <div className="auth-main"><Brand /><section className="auth-card">
      <Link className="back-link" href={canResend ? "/" : "/login"}><ArrowLeft size={16} />{canResend ? "Home" : "Back to login"}</Link>
      <h1>{state.title}</h1><p>{state.text}</p>
      {!authEnabled && <div className="notice" role="status">Live authentication is unavailable in this environment. {process.env.NEXT_PUBLIC_DEMO_MODE !== "false" && <Link href="/demo">Try the public demo.</Link>}</div>}
      <form method="post" onSubmit={submit}>
        {mode !== "reset" && mode !== "confirm" && <label>Email address<input type="email" name="email" required autoComplete="email" placeholder="you@company.com" /></label>}
        {mode !== "forgot" && mode !== "confirm" && <label>Password<input type="password" name="password" required minLength={mode === "login" ? undefined : 8} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>}
        {mode === "login" && <Link className="link" href="/forgot-password">Forgot password?</Link>}
        <Button type="submit" disabled={!ready || pending || !authEnabled}>{pending ? "Please wait…" : state.button}<ArrowRight size={16} /></Button>
        {canResend && <Button type="submit" variant="outline" value="resend" formNoValidate disabled={!ready || pending || !authEnabled}>Resend confirmation email</Button>}
      </form>
      {!dismissed && callback === "password-updated" && <div className="notice" role="status">Your password was updated. Log in with your new password.</div>}
      {!!notice && <div className="notice" role="status">{notice}</div>}
      {(error || callbackError) && <div className="notice error" role="alert">{error || callbackError}</div>}
      {mode === "reset" && <p><Link className="link" href="/forgot-password">Request a new reset link</Link></p>}
      {mode === "login" && <p>New to Jebi? <Link className="link" href="/register">Create an account</Link></p>}
      {mode === "register" && <p>Already have an account? <Link className="link" href="/login">Log in</Link></p>}
    </section></div>
    <div className="auth-aside"><div><span className="feature-icon"><BookOpen size={24} /></span><h2>Find the answers in the documents you trust.</h2><p><Sparkles size={17} /> Knowledge, search, and research in one workspace.</p></div></div>
  </main>;
}
