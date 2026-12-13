"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Sparkles } from "lucide-react";
import { Brand } from "./brand";
import { Button } from "./ui/button";
import { getAuth } from "@/lib/auth-client";
import { authEnabled } from "@/lib/environment";

const configurations = {
  login: { title: "Welcome back.", text: "Sign in to your knowledge workspace.", button: "Log in" },
  register: { title: "Create your account.", text: "Start a workspace for your team’s documents and research.", button: "Create account" },
  forgot: { title: "Reset your password.", text: "We’ll email you a link to choose a new password.", button: "Send reset link" },
  reset: { title: "Choose a new password.", text: "Use at least eight characters.", button: "Update password" },
};

export function AuthPage({ mode }: { mode: keyof typeof configurations }) {
  const state = configurations[mode];
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setNotice("");
    const values = new FormData(event.currentTarget);
    const email = String(values.get("email") || "").trim();
    const password = String(values.get("password") || "");
    const auth = getAuth();
    try {
      if (!auth) throw new Error("Authentication is unavailable. You can explore the public demo.");
      const callback = window.location.origin + "/auth/callback";
      if (mode === "register") {
        const { data, error } = await auth.auth.signUp({ email, password, options: { emailRedirectTo: callback } });
        if (error) throw error;
        if (!data.session) {
          setNotice("Check your email for the confirmation link.");
          return;
        }
      } else if (mode === "forgot") {
        const { error } = await auth.auth.resetPasswordForEmail(email, { redirectTo: callback + "?next=/reset-password" });
        if (error) throw error;
        setNotice("If the address is registered, a password reset link will arrive shortly.");
        return;
      } else if (mode === "reset") {
        const { error } = await auth.auth.updateUser({ password });
        if (error) throw error;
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
      <Link className="back-link" href={mode === "forgot" || mode === "reset" ? "/login" : "/"}><ArrowLeft size={16} />{mode === "forgot" || mode === "reset" ? "Back to login" : "Home"}</Link>
      <h1>{state.title}</h1><p>{state.text}</p>
      {!authEnabled && <div className="notice" role="status">Live authentication is unavailable in this environment. {process.env.NEXT_PUBLIC_DEMO_MODE !== "false" && <Link href="/demo">Try the public demo.</Link>}</div>}
      <form onSubmit={submit}>
        {mode !== "reset" && <label>Email address<input type="email" name="email" required autoComplete="email" placeholder="you@company.com" /></label>}
        {mode !== "forgot" && <label>Password<input type="password" name="password" required minLength={mode === "login" ? undefined : 8} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>}
        {mode === "login" && <Link className="link" href="/forgot-password">Forgot password?</Link>}
        <Button type="submit" disabled={pending || !authEnabled}>{pending ? "Please wait…" : state.button}<ArrowRight size={16} /></Button>
      </form>
      {!!notice && <div className="notice" role="status">{notice}</div>}
      {!!error && <div className="notice error" role="alert">{error}</div>}
      {mode === "login" && <p>New to Jebi? <Link className="link" href="/register">Create an account</Link></p>}
      {mode === "register" && <p>Already have an account? <Link className="link" href="/login">Log in</Link></p>}
    </section></div>
    <div className="auth-aside"><div><span className="feature-icon"><BookOpen size={24} /></span><h2>Find the answers in the documents you trust.</h2><p><Sparkles size={17} /> Knowledge, search, and research in one workspace.</p></div></div>
  </main>;
}
