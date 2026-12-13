"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowUpRight, Bell, CheckCircle2, ChevronDown, Menu, Moon, PanelLeftClose, PanelLeftOpen, Plus, Sun, X } from "lucide-react";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { api, json, type Items, type Named } from "@/lib/api";
import { getAuth } from "@/lib/auth-client";
import { sections, type Section } from "@/lib/sections";
import { problem, State, useResource, type ViewProps } from "./shared";
import { Dashboard } from "./dashboard";

const Assistant = dynamic(() => import("./assistant").then((file) => file.Assistant), { loading: () => <State loading /> });
const Library = dynamic(() => import("./library").then((file) => file.Library), { loading: () => <State loading /> });
const Operations = dynamic(() => import("./operations").then((file) => file.Operations), { loading: () => <State loading /> });

export function Workspace({ section, demo = false, initialConversation }: { section: Section; demo?: boolean; initialConversation?: string }) {
  const root = demo ? "/demo" : "/workspace";
  const router = useRouter();
  const [activeWorkspace, setActiveWorkspace] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [mobile, setMobile] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [theme, setTheme] = useState("");
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean }>();
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const workspaces = useResource<Items<Named>>(demo ? null : "/workspaces", refresh);
  const available = workspaces.data?.items ?? [];
  const workspace = available.find((entry) => entry.id === activeWorkspace) ?? available[0];
  const sectionInfo = sections.find((item) => item.key === section)!;

  useEffect(() => {
    const browserTheme = localStorage.getItem("jebi-theme");
    if (browserTheme === "dark" || browserTheme === "light") document.documentElement.dataset.theme = browserTheme;
    const selectedWorkspace = sessionStorage.getItem("jebi-active-workspace");
    if (!selectedWorkspace) return;
    const timer = window.setTimeout(() => setActiveWorkspace(selectedWorkspace), 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(undefined), 4200);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  useEffect(() => {
    if (!mobile) return;
    function close(event: KeyboardEvent) { if (event.key === "Escape") setMobile(false); }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [mobile]);

  function notify(message: string, failed = false) { setFeedback({ message, failed }); }

  function toggleTheme() {
    const isDark = (theme || document.documentElement.dataset.theme) === "dark";
    const next = isDark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("jebi-theme", next);
    setTheme(next);
  }

  function selectWorkspace(id: string) {
    setActiveWorkspace(id);
    sessionStorage.setItem("jebi-active-workspace", id);
  }

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get("name");
    setSubmitting(true);
    try {
      const created = await api<Named>("/workspaces", json({ name }));
      selectWorkspace(created.id);
      setRefresh((value) => value + 1);
      setCreating(false);
      notify("Workspace created.");
    } catch (error) { notify(problem(error), true); }
    finally { setSubmitting(false); }
  }

  async function signOut() {
    const { error } = (await getAuth()?.auth.signOut()) ?? {};
    if (error) return notify(error.message, true);
    router.replace("/login");
    router.refresh();
  }

  const base = demo ? "" : "/workspaces/" + (workspace?.id || "");
  const view: ViewProps = { demo, root, base, notify, role: workspace?.role };
  const canView = demo || !!workspace;
  const showCreate = !demo && !workspaces.loading && !workspaces.error && (creating || !canView);

  return <div className={"app-frame " + (collapsed ? "app-collapsed " : "") + (mobile ? "mobile-open" : "")}>
    <button type="button" className="mobile-overlay" aria-label="Close menu" onClick={() => setMobile(false)} />
    <aside className="app-sidebar">
      <div className="sidebar-brand"><Brand compact={collapsed && !mobile}/><button className="icon-button collapse-button" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button><button className="icon-button mobile-menu-close" aria-label="Close navigation" onClick={() => setMobile(false)}><X size={20}/></button></div>
      <div className="workspace-switcher"><div className="workspace-avatar">{demo ? "S" : (workspace?.name[0] || "J").toUpperCase()}</div><div className="workspace-switch-content">{demo ? <strong>Sample workspace</strong> : <select aria-label="Active workspace" onChange={(event) => selectWorkspace(event.target.value)} value={workspace?.id || ""}>
        {!workspace && <option value="">Select workspace</option>}
        {available.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>}<small>{demo ? "Public demo" : workspace?.role || "Private workspace"}</small></div>{demo ? <ChevronDown className="muted" size={14}/> : <button className="icon-button" aria-label="Create workspace" onClick={() => setCreating(true)}><Plus size={17}/></button>}</div>
      <nav className="app-nav" aria-label="Workspace navigation">{["Workspace", "Intelligence", "Account"].map((group) => <div key={group} className="nav-group"><div className="nav-label">{group}</div>{sections.filter((item) => item.group === group && (item.key !== "admin" || demo || ["owner", "administrator"].includes(workspace?.role ?? ""))).map((item) => <Link key={item.key} title={item.name} href={item.key === "dashboard" ? root : root + "/" + item.key} aria-current={section === item.key ? "page" : undefined} onClick={() => setMobile(false)}><item.icon size={17}/><span>{item.name}</span></Link>)}</div>)}</nav>
      <div className="sidebar-end">{demo ? <Link href="/"><ArrowUpRight size={17}/><span>Back to website</span></Link> : <button onClick={() => void signOut()}><ArrowUpRight size={17}/><span>Sign out</span></button>}</div>
    </aside>
    <div className="app-content">
      <header className="app-header"><div><button className="icon-button mobile-menu-open" type="button" aria-label="Open navigation" aria-expanded={mobile} onClick={() => setMobile(true)}><Menu size={22}/></button><span className="crumb-root">Workspace</span><span className="crumb-slash">/</span><strong>{sectionInfo.name}</strong></div><div className="top-actions"><button type="button" className="icon-button" onClick={toggleTheme} aria-label="Toggle color theme">{theme === "dark" ? <Sun size={18}/> : <Moon size={18}/>}</button><Link className="icon-button" aria-label="Notifications" href={root + "/notifications"}><Bell size={18}/></Link>{demo && <Link className="header-login" href="/login">Log in <ArrowUpRight size={14}/></Link>}</div></header>
      <main className="app-main" id="main-content">
        {demo && <div className="demo-banner"><span><i/> Public demo</span> <span>Sample data and deterministic answers</span></div>}
        <div className="page-heading"><div><h1>{sectionInfo.name}</h1><p>{sectionInfo.description}</p></div>{section === "dashboard" && canView && <Button asChild><Link href={root + "/assistant"}><Plus size={17}/> Ask a question</Link></Button>}</div>
        <State loading={workspaces.loading} error={workspaces.error}/>
        {showCreate && <form className="panel workspace-create" onSubmit={createWorkspace}><h2>Create a workspace</h2><label>Name<input required name="name" maxLength={100} placeholder="Knowledge team"/></label><div className="row-actions"><Button type="submit" disabled={submitting}>{submitting ? "Creating…" : "Create workspace"}</Button>{canView && <Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>}</div></form>}
        {(canView || section === "profile" || section === "help" || section === "settings") && <div key={base}>
          {section === "dashboard" && <Dashboard {...view}/>}
          {(section === "assistant" || section === "conversations") && <Assistant key={initialConversation || section} {...view} historyOnly={section === "conversations"} initialConversation={initialConversation}/>}
          {(section === "knowledge" || section === "documents" || section === "search") && <Library {...view} section={section}/>}
          {section !== "dashboard" && section !== "assistant" && section !== "conversations" && section !== "knowledge" && section !== "documents" && section !== "search" && <Operations {...view} section={section}/>}
        </div>}
      </main>
    </div>
    {feedback && <div className={"toast " + (feedback.failed ? "error" : "")} role={feedback.failed ? "alert" : "status"}><CheckCircle2 size={18}/><span>{feedback.message}</span><button className="icon-button" type="button" aria-label="Dismiss notification" onClick={() => setFeedback(undefined)}><X size={16}/></button></div>}
  </div>;
}
