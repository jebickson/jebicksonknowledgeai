"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import Markdown from "@/components/ui/markdown";
import { Activity, ArrowRight, Bell, BookOpen, CircleCheck, Download, FileBarChart2, Network, Plus, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, download, json, saveBlob, stream, type Items } from "@/lib/api";
import { apiUrl } from "@/lib/environment";
import { demoAnswer, demoExecutions, demos, demoUsage, suggested, workforce, type Citation, type KnowledgeDocument } from "@/lib/demo";
import { date, Modal, number, problem, readDemo, SourceModal, Sources, State, Status, useResource, writeDemo, type ViewProps } from "./shared";
import { UsageChart } from "./usage-chart";

type Operation = "agents" | "executions" | "reports" | "analytics" | "notifications" | "profile" | "settings" | "admin" | "help";

export function Operations({ section, ...view }: ViewProps & { section: Operation }) {
  switch (section) {
    case "agents": return <Agents {...view}/>;
    case "executions": return <Executions {...view}/>;
    case "reports": return <Reports {...view}/>;
    case "analytics": return <Analytics {...view}/>;
    case "notifications": return <Notifications {...view}/>;
    case "profile": return <Account {...view} profile/>;
    case "settings": return <Account {...view}/>;
    case "admin": return <Admin {...view}/>;
    case "help": return <Help {...view}/>;
  }
}

type Agent = { id: string; name: string; description?: string; enabled?: boolean };
type AgentEvent = { id?: string; agent?: string; status?: string; duration_ms?: number; tokens?: number; message?: string; created_at?: string };
type Execution = { id: string; question?: string; mode?: string; status?: string; duration_ms?: number; tokens?: number; events?: AgentEvent[]; created_at?: string; error?: string; conversation_id?: string };
function Agents({ demo, base, root }: ViewProps) {
  const request = useResource<Items<Agent>>(demo ? null : base + "/agents");
  const agents = demo ? workforce : request.data?.items || [];
  return <>
    <section className="panel workflow-panel"><div className="panel-heading"><div><h2>Workflow paths</h2><p>The supervisor chooses agents based on the request.</p></div><Network size={21}/></div>
      <div className="path-row"><strong>Quick answer</strong><span>Supervisor</span><ArrowRight size={15}/><span>Retrieval</span><ArrowRight size={15}/><span>Response</span></div>
      <div className="path-row"><strong>Deep research</strong><span>Supervisor</span><ArrowRight size={15}/><span>Retrieval</span><ArrowRight size={15}/><span>Research</span><ArrowRight size={15}/><span>Verification</span><ArrowRight size={15}/><span>Response</span></div>
      <Button asChild variant="outline"><Link href={root + "/executions"}>Open execution history <ArrowRight size={16}/></Link></Button>
    </section>
    <State loading={request.loading} error={request.error} empty={!agents.length ? "No agents are available." : undefined}>
      <div className="card-grid">{agents.map((agent) => <article key={agent.id} className="panel agent-card"><span className="feature-icon"><Activity size={20}/></span><h2>{agent.name}</h2><p className="muted">{agent.description || workforce.find((item) => item.name.toLowerCase() === agent.name.toLowerCase())?.description || "Workflow agent"}</p></article>)}</div>
    </State>
  </>;
}

function Executions({ demo, base, root, notify }: ViewProps) {
  const [focused, setFocused] = useState<Execution>();
  const [refresh, setRefresh] = useState(0);
  const [retry, setRetry] = useState(false);
  const [status, setStatus] = useState("");
  const request = useResource<Items<Execution>>(demo ? null : base + "/agent-executions", refresh, 12000);
  const execution = useResource<Execution>(!demo && focused ? base + "/agent-executions/" + focused.id : null, refresh, 6000);
  const entries = demo ? demoExecutions : request.data?.items || [];
  const detail = execution.data || focused;

  async function rerun(id: string) {
    setRetry(true);
    setStatus("Retrying workflow…");
    try {
      await stream(base + "/agent-executions/" + id + "/retry", { method: "POST" }, (event) => {
        if (event.type === "event") setStatus([event.agent, event.status].filter(Boolean).join(" · "));
        if (event.type === "error") throw new Error(event.message || "Retry failed.");
      });
      notify("Workflow completed.");
      setFocused(undefined);
    } catch (error) { notify(problem(error), true); }
    finally { setRefresh((value) => value + 1); setRetry(false); setStatus(""); }
  }

  return <section className="panel"><div className="panel-heading"><div><h2>Workflow history</h2><p>{demo ? "Sample execution traces" : "Recent assistant and report runs"}</p></div><Button variant="outline" onClick={() => setRefresh((value) => value + 1)}><RotateCcw size={15}/> Refresh</Button></div>
    <State loading={request.loading} error={request.error} empty={!entries.length ? "No agent runs yet. Ask the assistant a question to start one." : undefined}><ul className="data-list">{entries.map((entry) => <li key={entry.id}><div><button type="button" className="list-title" onClick={() => setFocused(entry)}>{entry.question || "Workflow execution"}</button><small>{(entry.mode || "workflow").replace(/_/g, " ")} · {number(entry.duration_ms)} ms · {number(entry.tokens)} tokens</small></div><Status value={entry.status}/></li>)}</ul></State>
    {detail && <Modal title="Execution details" close={() => { if (!retry) setFocused(undefined); }}><p>{detail.question || "Workflow execution"}</p><div className="row-actions"><Status value={detail.status}/><span className="muted">{number(detail.duration_ms)} ms · {number(detail.tokens)} tokens</span></div>
      {!!detail.error && <p className="notice error">{detail.error}</p>}
      <State loading={execution.loading} error={execution.error} empty={!detail.events?.length ? "No events have been recorded." : undefined}><ol className="data-list timeline">{detail.events?.map((event, index) => <li key={event.id || index}><div><strong>{event.agent || "Workflow"}</strong><small>{number(event.duration_ms)} ms · {number(event.tokens)} tokens</small>{event.message && <p>{event.message}</p>}</div><Status value={event.status}/></li>)}</ol></State>
      {status && <p role="status">{status}</p>}
      <div className="row-actions">{!demo && <Button disabled={retry || detail.status === "running"} onClick={() => void rerun(detail.id)}>Retry workflow</Button>}{detail.conversation_id && <Button asChild variant="outline"><Link href={root + "/assistant?conversation=" + encodeURIComponent(detail.conversation_id)}>Open conversation</Link></Button>}</div>
    </Modal>}
  </section>;
}

type Report = { id: string; title: string; kind?: string; created_at?: string; content?: string; markdown?: string; citations?: Citation[]; status?: string };
const reportKinds = { summary: "Document summary", research: "Research report", comparison: "Comparison report", dataset: "Dataset analysis" };
const sampleQuestion = suggested[2];
const sampleResult = demoAnswer(sampleQuestion);
const defaultReports: Report[] = [{ id: "pilot", title: "Product pilot brief", kind: "summary", content: "## Executive summary\n\n" + sampleResult.answer, citations: sampleResult.citations }];
function Reports({ demo, base, notify }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState<Report>();
  const [citation, setCitation] = useState<Citation>();
  const [sampleReports, setSampleReports] = useState(defaultReports);
  const request = useResource<Items<Report>>(demo ? null : base + "/reports", refresh);
  const detailed = useResource<Report>(!demo && preview && !preview.content && !preview.markdown ? base + "/reports/" + preview.id : null);
  const docs = useResource<Items<KnowledgeDocument>>(demo ? null : base + "/documents");
  const entries = demo ? sampleReports : request.data?.items || [];
  useEffect(() => {
    if (!demo) return;
    const timer = window.setTimeout(() => setSampleReports(readDemo("reports", defaultReports)), 0);
    return () => window.clearTimeout(timer);
  }, [demo]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const { title, kind, question, document } = Object.fromEntries(fields);
    const document_ids = document ? [String(document)] : undefined;
    setWorking(true);
    try {
      if (demo) {
        const result = demoAnswer(String(question), { document_ids });
        const created = { id: crypto.randomUUID(), title: String(title), kind: String(kind), content: "## Executive summary\n\n" + result.answer, citations: result.citations };
        const updated = [created, ...sampleReports];
        setSampleReports(updated);
        writeDemo("reports", updated);
        setPreview(created);
      } else {
        await api(base + "/reports", json({ title, kind, question, document_ids }));
        setRefresh((value) => value + 1);
      }
      notify(demo ? "Sample report created." : "Report created.");
    } catch (error) { notify(problem(error), true); }
    finally { setWorking(false); }
  }

  async function exportReport(report: Report, format: "md" | "pdf" | "csv") {
    try {
      if (!demo) await download(base + "/reports/" + report.id + "/export?format=" + format, "knowledge-report." + format);
      else {
        const references = report.citations?.map((source) => "- " + source.title + " — " + source.excerpt).join("\n");
        saveBlob(new Blob(["# " + report.title + "\n\n" + (report.content || "") + (references ? "\n\n## Sources\n\n" + references : "")], { type: "text/markdown" }), "sample-report.md");
      }
    } catch (error) { notify(problem(error), true); }
  }

  const report = detailed.data || preview;
  return <div className="content-grid">
    <section className="panel"><div className="panel-heading"><div><h2>Create a report</h2><p>{demo ? "Generate an example from sample documents." : "Use indexed evidence to generate a shareable report."}</p></div><FileBarChart2 size={20}/></div>
      <form onSubmit={create}><label>Report title<input name="title" required maxLength={140}/></label><label>Report type<select name="kind">{Object.entries(reportKinds).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label><label>Research question<textarea name="question" required maxLength={4000} placeholder={sampleQuestion}/></label><label>Source document<select name="document"><option value="">All documents</option>{(demo ? demos : docs.data?.items || []).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><Button type="submit" disabled={working}><Plus size={16}/> {working ? "Creating…" : "Create report"}</Button></form>
    </section>
    <section className="panel"><div className="panel-heading"><div><h2>Saved reports</h2><p>Open or export a report.</p></div></div><State loading={request.loading} error={request.error} empty={!entries.length ? "No reports saved yet." : undefined}>
      <ul className="data-list">{entries.map((entry) => <li key={entry.id}><div><button type="button" className="list-title" onClick={() => setPreview(entry)}>{entry.title}</button><small>{reportKinds[entry.kind as keyof typeof reportKinds] || "Report"}{entry.created_at ? " · " + date(entry.created_at) : ""}</small></div><button type="button" className="icon-button" aria-label={"Export " + entry.title + " as Markdown"} onClick={() => void exportReport(entry, "md")}><Download size={17}/></button></li>)}</ul>
    </State></section>
    {report && <Modal title={report.title} close={() => setPreview(undefined)}><State loading={detailed.loading} error={detailed.error}><div className="markdown"><Markdown>{report.markdown || report.content || "Use an export to read this report."}</Markdown></div>{!!report.citations?.length && <Sources items={report.citations} open={setCitation}/>}</State>
      <div className="row-actions report-downloads">{(demo ? ["md"] as const : ["md", "pdf", "csv"] as const).map((format) => <Button type="button" variant="outline" key={format} onClick={() => void exportReport(report, format)}><Download size={15}/>{format === "md" ? "Markdown" : format.toUpperCase()}</Button>)}</div>
    </Modal>}
    {citation && <SourceModal current={citation} close={() => setCitation(undefined)} base={base} demo={demo}/>}
  </div>;
}

type Cell = string | boolean | number | null;
type Dataset = {
  columns?: (string | ({ name: string } & Record<string, Cell>))[];
  row_count?: number;
  rows?: number | Record<string, Cell>[];
  preview?: Record<string, Cell>[];
  missing?: Record<string, number>;
  missing_values?: number;
  descriptive?: Record<string, Record<string, Cell>>;
  statistics?: Record<string, Record<string, Cell>>;
  trend?: Record<string, Cell>[];
  correlations?: Record<string, Cell>[];
  grouped?: Record<string, Cell>[];
  [key: string]: unknown;
};
const sampleDataset: Dataset = {
  row_count: 6,
  columns: [{ name: "week", type: "integer", missing: 0 }, { name: "queries", type: "integer", missing: 0, mean: 46.5, min: 24, max: 74 }],
  preview: demoUsage.map((item, index) => ({ week: index + 1, queries: item.count })),
  missing_values: 0,
};
function Analytics({ demo, base, root, notify }: ViewProps) {
  const request = useResource<{ usage?: { date?: string; label?: string; count?: number; tokens?: number; executions?: number }[]; metrics?: Record<string, number> }>(demo ? null : base + "/analytics");
  const docs = useResource<Items<KnowledgeDocument>>(demo ? null : base + "/documents");
  const [result, setResult] = useState<Dataset>();
  const [busy, setBusy] = useState(false);
  const [document, setDocument] = useState(demo ? "usage" : "");
  const source = (demo ? demos : docs.data?.items || []).filter((item) => /\.(csv|xlsx)$/i.test(item.filename || item.title));
  const usage = demo ? demoUsage : (request.data?.usage || []).map((point, index) => ({ label: point.label || point.date || String(index + 1), count: point.count ?? point.tokens ?? point.executions ?? 0 }));

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const optional = (key: string) => String(form.get(key) || "").trim() || undefined;
    try {
      setResult(demo ? sampleDataset : await api<Dataset>(base + "/analytics/dataset", json({ document_id: document, sheet: optional("sheet"), group_by: optional("group_by"), metric: optional("metric"), date_column: optional("date_column") })));
    } catch (error) { notify(problem(error), true); }
    finally { setBusy(false); }
  }

  const rows = result?.preview ?? (Array.isArray(result?.rows) ? result.rows : []);
  const columns = result?.columns?.length ? result.columns.map((column) => typeof column === "string" ? column : column.name) : Object.keys(rows[0] || {});
  const summaries = result?.columns?.filter((column) => typeof column !== "string") ?? [];
  const numericColumn = columns.find((column) => rows.some((row) => typeof row[column] === "number") && !["week", "date"].includes(column.toLowerCase()));
  const chart = numericColumn ? rows.map((row, index) => ({ label: String(row[columns[0]] ?? index + 1), count: Number(row[numericColumn]) || 0 })) : [];

  function csv() {
    const safe = (value: unknown) => {
      const text = String(value ?? "");
      const escaped = typeof value === "string" && (/^[=+\-@]/.test(text.trimStart()) || /^[\t\r\n]/.test(text)) ? "'" + text : text;
      return '"' + escaped.replaceAll('"', '""') + '"';
    };
    const content = [columns.map(safe).join(","), ...rows.map((row) => columns.map((key) => safe(row[key])).join(","))].join("\r\n");
    saveBlob(new Blob([content], { type: "text/csv" }), "dataset-preview.csv");
  }

  return <div className="content-grid">
    <section className="panel"><div className="panel-heading"><div><h2>Workspace activity</h2><p>{demo ? "Sample questions over time" : "Recorded usage over time"}</p></div><Activity size={20}/></div><State loading={request.loading} error={request.error} empty={!usage.length ? "No usage data yet." : undefined}><UsageChart data={usage}/></State></section>
    <section className="panel"><div className="panel-heading"><div><h2>Explore a dataset</h2><p>Select an uploaded CSV or XLSX document.</p></div></div>
      <form onSubmit={analyze}><label>Dataset<select required value={document} onChange={(event) => setDocument(event.target.value)}><option value="">Choose a dataset</option>{source.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      {!demo && <div className="form-grid"><label>Worksheet<input name="sheet" placeholder="First worksheet by default"/></label><label>Group by<input name="group_by" placeholder="Column name"/></label><label>Metric column<input name="metric" placeholder="Numeric column name"/></label><label>Date column<input name="date_column" placeholder="Detect automatically"/></label></div>}
      <div className="row-actions"><Button type="submit" disabled={busy || !document}>{busy ? "Analyzing…" : "Analyze dataset"}</Button><Button variant="outline" asChild><Link href={root + "/assistant"}>Ask a question <ArrowRight size={15}/></Link></Button></div></form>
    </section>
    {result && <section className="panel wide-panel">
      <div className="panel-heading"><div><h2>Dataset preview</h2><p>{number(result.row_count ?? (typeof result.rows === "number" ? result.rows : rows.length))} rows · {columns.length} columns</p></div><Button variant="outline" onClick={csv} disabled={!rows.length}><Download size={16}/> Export preview</Button></div>
      {rows.length > 0 && <DataTable rows={rows} columns={columns}/>}
      {chart.length > 0 && <div className="dataset-chart"><h3>{numericColumn}</h3><UsageChart data={chart}/></div>}
      {typeof result.missing_values === "number" && <p className="muted">Missing cells {number(result.missing_values)}</p>}
      {summaries.length > 0 && <div className="dataset-chart"><h3>Column statistics</h3><DataTable rows={summaries} columns={[...new Set(summaries.flatMap(Object.keys))]}/></div>}
      <div className="stat-grid">{([["Grouped aggregations", result.grouped], ["Correlations", result.correlations], ["Trends", result.trend]] as const).map(([label, values]) => values?.length ? <section key={label}><h3>{label}</h3><DataTable rows={values} columns={Object.keys(values[0])}/></section> : null)}</div>
    </section>}
  </div>;
}

function DataTable({ rows, columns }: { rows: Record<string, Cell>[]; columns: string[] }) {
  return <div className="table-scroll"><table><thead><tr>{columns.map((column) => <th scope="col" key={column}>{column}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index}>{columns.map((column) => <td key={column}>{String(row[column] ?? "—")}</td>)}</tr>)}</tbody></table></div>;
}

type Notification = { id: string; title?: string; message?: string; body?: string; read?: boolean; read_at?: string; created_at?: string };
const sampleNotices: Notification[] = [{ id: "notice-index", title: "Sample library indexed", message: "Four public sample documents are available for search." }];
function Notifications({ demo, base, notify }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  const [notices, setNotices] = useState(sampleNotices);
  const request = useResource<Items<Notification>>(demo ? null : base + "/notifications", refresh);
  const entries = demo ? notices : request.data?.items || [];
  async function mark(id: string) {
    try {
      if (demo) setNotices((current) => current.map((entry) => entry.id === id ? { ...entry, read: true } : entry));
      else { await api(base + "/notifications/" + id, json({ read: true }, "PATCH")); setRefresh((value) => value + 1); }
      notify("Marked as read.");
    } catch (error) { notify(problem(error), true); }
  }
  return <section className="panel"><div className="panel-heading"><div><h2>Inbox</h2><p>{demo ? "Sample workspace updates" : "Notifications for your account"}</p></div><Bell size={20}/></div><State loading={request.loading} error={request.error} empty={!entries.length ? "You’re all caught up." : undefined}><ul className="data-list">{entries.map((entry) => <li key={entry.id}><div><strong>{entry.title || "Workspace update"}</strong><p>{entry.message || entry.body}</p><small>{entry.created_at ? date(entry.created_at) : ""}</small></div>{entry.read || entry.read_at ? <Status value="read"/> : <Button variant="outline" onClick={() => void mark(entry.id)}><CircleCheck size={15}/> Mark read</Button>}</li>)}</ul></State></section>;
}

type AccountData = { display_name?: string; email?: string; preferences?: { theme?: string } };
function Account({ demo, base, notify, profile = false }: ViewProps & { profile?: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const path = profile ? "/me" : "/settings";
  const request = useResource<AccountData>(!demo ? path : null, refresh);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const display_name = String(form.get("display_name") || "").trim();
    const theme = String(form.get("theme") || "light");
    setBusy(true);
    try {
      if (!demo) await api(path, json(profile ? { display_name } : { preferences: { ...request.data?.preferences, theme } }, "PATCH"));
      if (!profile) {
        document.documentElement.dataset.theme = theme;
        localStorage.setItem("jebi-theme", theme);
      }
      setRefresh((value) => value + 1);
      notify(profile ? "Profile updated." : "Preferences saved.");
    } catch (error) { notify(problem(error), true); }
    finally { setBusy(false); }
  }
  return <div className="content-grid">
    <section className="panel"><div className="panel-heading"><div><h2>{profile ? "Personal information" : "Appearance"}</h2><p>{profile ? "The name shown to your workspace." : "Select a color theme for the workspace."}</p></div></div>
      <State loading={request.loading} error={request.error}><form onSubmit={save} key={refresh}>
        {profile ? <><label>Display name<input name="display_name" required maxLength={100} defaultValue={demo ? "Sample visitor" : request.data?.display_name} disabled={demo}/></label>{request.data?.email && <label>Email address<input value={request.data.email} readOnly/></label>}{demo && <p className="muted">Sign in to manage a personal profile.</p>}</> : <label>Color theme<select name="theme" defaultValue={request.data?.preferences?.theme || (typeof document !== "undefined" ? document.documentElement.dataset.theme : "") || "light"}><option value="light">Light</option><option value="dark">Dark</option></select></label>}
        {(!demo || !profile) && <Button type="submit" disabled={busy}>Save changes</Button>}
      </form></State>
    </section>
    {!profile && <section className="panel"><div className="panel-heading"><div><h2>Workspace connection</h2><p>{demo ? "Public sample workspace" : "The active workspace for this session."}</p></div></div><p className="muted">{demo ? "All sample questions and data run in the browser." : "Use the sidebar to switch or create workspaces."}</p>{!demo && base && <span className="mono">Workspace ID {base.split("/").at(-1)}</span>}</section>}
  </div>;
}

type Member = { user_id: string; email?: string; display_name?: string; role: string; active: boolean };
type AdminData = { role: string; members?: Member[]; audit_logs?: Record<string, Cell>[]; feedback?: Record<string, Cell>[]; usage?: Record<string, Cell>[]; configuration?: Record<string, Cell> };
function Admin({ demo, base, notify }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState("");
  const [removing, setRemoving] = useState<Member>();
  const request = useResource<AdminData>(demo ? null : base + "/admin", refresh);
  const profile = useResource<{ id: string; is_admin: boolean }>(demo ? null : "/me");
  const availableRoles = request.data?.role === "owner" ? ["administrator", "member", "viewer"] : ["member", "viewer"];
  async function update(userId: string, role: string) {
    setWorking(userId);
    try { await api(base + "/admin/members/" + userId, json({ role }, "PUT")); setRefresh((value) => value + 1); notify("Role updated."); }
    catch (error) { notify(problem(error), true); }
    finally { setWorking(""); }
  }
  async function manage(member: Member, action: "remove" | "status") {
    setWorking(member.user_id);
    try {
      if (action === "remove") {
        await api(base + "/admin/members/" + member.user_id, { method: "DELETE" });
        setRemoving(undefined);
      } else {
        await api(base + "/admin/accounts/" + member.user_id + "?active=" + String(!member.active), { method: "PATCH" });
      }
      setRefresh((value) => value + 1);
      notify(action === "remove" ? "Member removed." : "Account status updated.");
    } catch (error) { notify(problem(error), true); }
    finally { setWorking(""); }
  }
  if (demo) return <section className="panel"><div className="panel-heading"><div><h2>Workspace administration</h2><p>Available to authorized users in private workspaces.</p></div><ShieldCheck size={20}/></div><Button asChild><Link href="/login">Log in <ArrowRight size={15}/></Link></Button></section>;
  const members = request.data?.members || [];
  return <State loading={request.loading} error={request.error}>
    <section className="panel"><div className="panel-heading"><div><h2>Workspace members</h2><p>Review and update workspace roles.</p></div><ShieldCheck size={20}/></div>
      <form className="row-actions" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void update(String(data.get("user_id")).trim(), String(data.get("role")));
      }}><label>Registered user ID<input name="user_id" required pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"/></label><label>Role<select name="role" defaultValue="member">{availableRoles.map((role) => <option key={role}>{role}</option>)}</select></label><Button type="submit" variant="outline" disabled={!!working}>Add member</Button></form>
      <State empty={!members.length ? "No members found." : undefined}><ul className="data-list">{members.map((member) => {
        const id = member.user_id;
        const manageable = profile.data?.id !== id && availableRoles.includes(member.role);
        return <li key={id}><div><strong>{member.display_name || member.email || id}</strong><small>{member.role} · {member.active ? "Active" : "Disabled"}</small></div>
          <div className="row-actions">{manageable && <><form className="row-actions" onSubmit={(event) => { event.preventDefault(); void update(id, String(new FormData(event.currentTarget).get("role"))); }}><label className="sr-only" htmlFor={"role-" + id}>Role</label><select id={"role-" + id} name="role" defaultValue={member.role}>{availableRoles.map((role) => <option key={role}>{role}</option>)}</select><Button type="submit" variant="outline" disabled={!!working}>Save</Button></form><Button type="button" variant="ghost" onClick={() => setRemoving(member)}>Remove</Button></>}
          {profile.data?.is_admin && profile.data.id !== id && <Button variant="outline" disabled={!!working} onClick={() => void manage(member, "status")}>{member.active ? "Disable account" : "Enable account"}</Button>}</div></li>;
      })}</ul></State>
    </section>
    {removing && <Modal title="Remove workspace member?" close={() => setRemoving(undefined)}><p>{removing.display_name || removing.email || removing.user_id} will lose access to this workspace.</p><Button variant="danger" disabled={!!working} onClick={() => void manage(removing, "remove")}>Remove member</Button></Modal>}
    <div className="content-grid">{([["Audit logs", request.data?.audit_logs], ["Feedback", request.data?.feedback], ["Usage", request.data?.usage], ["Configuration", request.data?.configuration ? [request.data.configuration] : undefined]] as const).map(([title, entries]) => <section className="panel" key={title}><div className="panel-heading"><h2>{title}</h2></div><State empty={!entries?.length ? "No records available." : undefined}>{!!entries?.length && <DataTable rows={entries} columns={Object.keys(entries[0])}/>}</State></section>)}</div>
  </State>;
}

function Help({ demo, root }: ViewProps) {
  const questions = [
    ["How do I add my documents?", "Open Documents and choose files or drag them into the upload area. The processing status updates as each document is extracted and indexed."],
    ["What does a citation open?", "Select a source card to read the indexed excerpt and its page when available. In a private workspace, the source also links to an authorized download."],
    ["When should I use Deep Research?", "Use it to compare information across documents or gather findings from several sources. Use Quick Answer for a direct question."],
    ["How does the demo work?", "The public demo reads a fixed set of sample records and selects matching excerpts with deterministic rules. It makes no paid AI requests."],
    ["How do I inspect an agent run?", "Open Execution History and select a run to see agent statuses, durations, and safe execution messages."],
  ];
  return <div className="content-grid"><section className="panel"><div className="panel-heading"><div><h2>Frequently asked questions</h2><p>Common tasks and explanations.</p></div><BookOpen size={20}/></div>
    <div className="faq">{questions.map(([question, answer]) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}</div>
  </section><section className="panel"><div className="panel-heading"><div><h2>Workspace resources</h2><p>Jump directly to a tool.</p></div></div><div className="quick-links"><Link href={root + "/documents"}>Document library <ArrowRight size={16}/></Link><Link href={root + "/assistant"}>AI Assistant <ArrowRight size={16}/></Link><Link href={root + "/executions"}>Execution history <ArrowRight size={16}/></Link>{!demo && <a href={apiUrl + "/docs"} target="_blank" rel="noreferrer">API documentation <ArrowRight size={16}/></a>}</div></section></div>;
}
