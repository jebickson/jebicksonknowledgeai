"use client";

import { useEffect } from "react";
import { callbackFlow, callbackPath, linkFailure } from "@/lib/auth-links";

export function AuthLinkFallback() {
  useEffect(() => {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const flow = callbackFlow(url.searchParams.get("type") || url.searchParams.get("next") ? url.searchParams : fragment);
    const failure = linkFailure(url.searchParams.get("error_code") ?? fragment.get("error_code"), url.searchParams.get("error") ?? fragment.get("error"));
    if (failure) {
      window.location.replace(callbackPath(flow, failure));
      return;
    }
    const code = url.searchParams.get("code");
    if (code && code.length <= 256) {
      const callback = new URL("/auth/callback", url.origin);
      callback.searchParams.set("code", code);
      if (flow === "recovery") callback.searchParams.set("next", "/reset-password");
      window.location.replace(callback.href);
    }
  }, []);
  return null;
}
