"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, FileText, Inbox, X } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import type { Citation } from "@/lib/demo";

export function useResource<T>(path: string | null, refresh = 0, interval = 0) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path: "" });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    async function load() {
      try {
        const data = await api<T>(path!, { signal: controller.signal });
        if (!controller.signal.aborted) setState({ path: path!, data });
      } catch (error) {
        if (!controller.signal.aborted) setState({ path: path!, error: problem(error) });
      }
    }
    void load();
    const timer = interval ? window.setInterval(() => void load(), interval) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [path, refresh, interval]);
  return {
    data: state.path === path ? state.data : undefined,
    error: state.path === path ? state.error : undefined,
    loading: Boolean(path && state.path !== path),
  };
}

export function problem(error: unknown) { return error instanceof Error ? error.message : "Something went wrong."; }
export function number(value: unknown) { return Number(value || 0).toLocaleString(); }
export function date(value?: string) { return value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : "—"; }
export function suffix(page: number | null) { return page ? "Page " + page : "Source excerpt"; }

export function State({ loading, error, empty, children }: { loading?: boolean; error?: string; empty?: string; children?: ReactNode }) {
  if (loading) return <div className="skeleton" role="status" aria-label="Loading"><i/><i/><i/></div>;
  if (error) return <div className="notice error" role="alert"><AlertCircle size={17} /> {error}</div>;
  if (empty) return <div className="empty-state"><Inbox size={30} /><p>{empty}</p></div>;
  return <>{children}</>;
}

export function Status({ value }: { value?: string }) {
  return <span className={"status-pill " + (value || "")}><i />{(value || "unknown").replace(/_/g, " ")}</span>;
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog className="workspace-modal" ref={dialog} aria-label={title} onCancel={close}>
    <div className="dialog-header"><h2>{title}</h2><Button aria-label="Close dialog" variant="ghost" type="button" onClick={close}><X size={20}/></Button></div>
    {children}
  </dialog>;
}

export function Sources({ items, open }: { items: Citation[]; open: (citation: Citation) => void }) {
  return <div className="sources">{items.map((citation, index) => <button type="button" className="source-card" key={citation.chunk_id || citation.document_id + index} onClick={() => open(citation)}>
    <FileText size={18} /><span><strong>{citation.label ? "[" + citation.label + "] " : ""}{citation.title}</strong><small>{suffix(citation.page)}</small></span>
  </button>)}</div>;
}

export function SourceModal({ current, close, base, demo }: { current: Citation; close: () => void; base: string; demo: boolean }) {
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  async function open() {
    setError("");
    setWorking(true);
    try {
      const { url } = await api<{ url: string }>(base + "/documents/" + current.document_id + "/download");
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname))) throw new Error("The document URL is invalid.");
      window.location.assign(parsed.href);
    } catch (error) { setError(problem(error)); }
    finally { setWorking(false); }
  }
  return <Modal title={current.title} close={close}>
    <p className="muted">{suffix(current.page)}{demo ? " · Public sample" : ""}</p>
    <blockquote>{current.excerpt}</blockquote>
    {error && <p role="alert">{error}</p>}
    {!demo && <Button onClick={() => void open()} disabled={working}>{working ? "Opening…" : "Open original document"}</Button>}
  </Modal>;
}

export type ViewProps = {
  demo: boolean;
  base: string;
  root: string;
  role?: string;
  notify: (message: string, failed?: boolean) => void;
};

const demoPrefix = "jebi-demo:";
export function readDemo<T>(key: string, initial: T): T {
  try {
    return JSON.parse(sessionStorage.getItem(demoPrefix + key) || "null") as T ?? initial;
  } catch { return initial; }
}
export function writeDemo<T>(key: string, value: T) {
  try { sessionStorage.setItem(demoPrefix + key, JSON.stringify(value)); } catch { /* Session storage may be unavailable. */ }
}
