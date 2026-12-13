"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { Activity, ArrowRight, BookOpen, Bot, CheckCircle2, Clock3, Database, Files, Gauge, Search, Upload } from "lucide-react";
import { date, number, State, Status, useResource, type ViewProps } from "./shared";
import { demoUsage, demos } from "@/lib/demo";

const UsageChart = dynamic(() => import("./usage-chart").then((module) => module.UsageChart), { loading: () => <State loading /> });
type ActivityRow = { title?: string; action?: string; message?: string; created_at?: string; status?: string };
type DashboardData = {
  metrics?: Record<string, number>;
  activity?: ActivityRow[];
  usage?: { label?: string; date?: string; count?: number; tokens?: number }[];
  agents?: { name?: string; agent?: string; count?: number; succeeded?: number; completed?: number; failed?: number }[];
  processing?: { status?: string; count?: number }[] | Record<string, number>;
  health?: string | Record<string, string>;
};

const metrics = [
  ["documents", "Total documents", Files],
  ["processed", "Processed documents", CheckCircle2],
  ["conversations", "AI conversations", Bot],
  ["executions", "Agent executions", Activity],
  ["knowledge_bases", "Knowledge bases", BookOpen],
  ["tokens", "Tokens consumed", Database],
  ["average_ms", "Avg. response time", Clock3],
] as const;

const sample: DashboardData = {
  metrics: { documents: 4, processed: 4, conversations: 2, executions: 2, knowledge_bases: 2, tokens: 1700, average_ms: 2700 },
  activity: demos.slice(0, 3).map((document) => ({ title: document.title + " indexed", created_at: document.created_at, status: "ready" })),
  usage: demoUsage,
  agents: [{ name: "Retrieval", completed: 2, failed: 0 }, { name: "Verification", completed: 1, failed: 0 }, { name: "Response", completed: 2, failed: 0 }],
  processing: [{ status: "ready", count: 4 }, { status: "queued", count: 0 }, { status: "failed", count: 0 }],
  health: "Sample status",
};

export function Dashboard({ demo, root, base }: ViewProps) {
  const request = useResource<DashboardData>(demo ? null : base + "/dashboard", 0, 30_000);
  const data = demo ? sample : request.data;
  const activity = data?.activity ?? [];
  const usage = (data?.usage ?? []).map((entry, index) => ({ label: entry.label || entry.date || String(index + 1), count: entry.count ?? entry.tokens ?? 0 }));
  const agents = (data?.agents ?? []).map((item, index) => ({ name: item.name || item.agent || "Agent " + (index + 1), completed: item.completed ?? item.succeeded ?? item.count ?? 0, failed: item.failed ?? 0 }));
  const processing = Array.isArray(data?.processing) ? data.processing : Object.entries(data?.processing ?? {}).map(([status, count]) => ({ status, count }));
  const health = typeof data?.health === "object" ? Object.entries(data.health).map(([name, value]) => name + " " + value).join(" · ") : data?.health;
  return <State loading={request.loading} error={request.error}>
    <div className="metrics-grid">{metrics.map(([key, name, Icon]) => <article className="metric-card" key={key}><div><span>{name}</span><Icon size={18}/></div><strong>{key === "average_ms" ? ((data?.metrics?.average_ms || 0) / 1000).toFixed(2) + "s" : number(data?.metrics?.[key])}</strong>{demo && <small>Sample</small>}</article>)}</div>
    <div className="content-grid dashboard-grid">
      <section className="panel"><div className="panel-heading"><div><h2>AI usage</h2><p>{demo ? "Sample queries over six weeks" : "Recorded activity over time"}</p></div><Activity size={20}/></div>{usage.length ? <UsageChart data={usage}/> : <State empty="Usage will appear after your first assistant request."/>}</section>
      <section className="panel"><div className="panel-heading"><div><h2>Quick actions</h2><p>Get to the next task.</p></div><Gauge size={20}/></div><div className="quick-links">
        {[{ href: "assistant", label: "Start a conversation", icon: Bot }, { href: "documents", label: demo ? "Explore documents" : "Upload documents", icon: Upload }, { href: "search", label: "Search knowledge", icon: Search }].map(({ href, label, icon: Icon }) => <Link key={href} href={root + "/" + href}><Icon size={18}/><span>{label}</span><ArrowRight size={16}/></Link>)}
      </div></section>
      <section className="panel"><div className="panel-heading"><div><h2>Recent activity</h2><p>Workspace updates and document events.</p></div></div>{activity.length ? <ul className="data-list">{activity.map((item, index) => <li key={index}><div><strong>{item.title || item.action || item.message || "Workspace activity"}</strong><small>{date(item.created_at)}</small></div>{item.status && <Status value={item.status}/>}</li>)}</ul> : <State empty="No recent activity."/>}</section>
      <section className="panel"><div className="panel-heading"><div><h2>Document processing</h2><p>Job status across the workspace.</p></div></div>{processing.length ? <ul className="data-list">{processing.map((item) => <li key={item.status}><Status value={item.status}/><strong>{number(item.count)}</strong></li>)}</ul> : <State empty="No processing jobs."/>}</section>
      <section className="panel"><div className="panel-heading"><div><h2>Agent performance</h2><p>Completed and failed agent events.</p></div></div>{agents.length ? <div className="agent-bars">{agents.map((item) => <div key={item.name}><span>{item.name}</span><progress aria-label={item.name + " completed"} value={item.completed} max={Math.max(1, ...agents.map(({ completed, failed }) => completed + failed))}/><small>{number(item.completed)} completed · {number(item.failed)} failed</small></div>)}</div> : <State empty="Agent metrics will appear after your first execution."/>}</section>
      <section className="panel"><div className="panel-heading"><div><h2>System health</h2><p>{demo ? "Illustrative workspace status" : "Backend status"}</p></div></div><div className="health-line"><CheckCircle2 size={18}/>{health || "API responding"}</div></section>
    </div>
  </State>;
}
