import { getAuth } from "./auth-client";
import { apiUrl } from "./environment";
import type { Citation } from "./demo";

export type Items<T> = { items: T[] };
export type Named = { id: string; name: string; description?: string; role?: string };
export type StreamEvent = {
  type: "start" | "event" | "token" | "done" | "error" | "heartbeat";
  text?: string;
  message?: string;
  answer?: string;
  agent?: string;
  status?: string;
  duration_ms?: number;
  conversation_id?: string;
  execution_id?: string;
  message_id?: string;
  citations?: Citation[];
};

export const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function request(path: string, init?: RequestInit) {
  const auth = getAuth();
  const session = await auth?.auth.getSession();
  const token = session?.data.session?.access_token;
  if (!token) throw new Error("Sign in to access your workspace.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", "Bearer " + token);
  const response = await fetch(apiUrl + "/api/v1" + path, { ...init, headers, cache: "no-store" });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message = data?.error?.message ?? data?.detail?.message ?? data?.detail;
    throw new Error(typeof message === "string" ? message : "Request failed (" + response.status + ").");
  }
  return response;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init);
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export async function stream(path: string, init: RequestInit, onEvent: (event: StreamEvent) => void) {
  const response = await request(path, init);
  if (!response.body) throw new Error("Streaming is unavailable.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      lines.filter((line) => line.trim()).forEach((line) => onEvent(JSON.parse(line) as StreamEvent));
    }
    if (buffer.trim()) onEvent(JSON.parse(buffer) as StreamEvent);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function download(path: string, name: string) {
  const response = await request(path);
  saveBlob(await response.blob(), name);
}
