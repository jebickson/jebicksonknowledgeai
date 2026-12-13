"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ArrowRight, BookOpen, Download, FileText, History, Pencil, Plus, RotateCw, Search as SearchIcon, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, json, type Items, type Named } from "@/lib/api";
import { demos, demoKnowledgeBases, demoSearch, suggested, type Citation, type KnowledgeDocument } from "@/lib/demo";
import { date, Modal, problem, SourceModal, State, Status, suffix, useResource, type ViewProps } from "./shared";

const accepted = ".pdf,.docx,.txt,.md,.csv,.xlsx";
const filters = ["People", "Security", "Product", "Analytics"];

export function Library(props: ViewProps & { section: "knowledge" | "documents" | "search" }) {
  if (props.section === "knowledge") return <Knowledge {...props}/>;
  if (props.section === "search") return <SearchView {...props}/>;
  return <Documents {...props}/>;
}

function Knowledge({ demo, root, base, notify }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useResource<Items<Named>>(demo ? null : base + "/knowledge-bases", refresh);
  const entries = demo ? demoKnowledgeBases : list.data?.items ?? [];
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await api(base + "/knowledge-bases", json({ name: input.get("name"), description: input.get("description") }));
      setRefresh((value) => value + 1);
      setCreating(false);
      notify("Knowledge base created.");
    } catch (error) { notify(problem(error), true); }
    finally { setBusy(false); }
  }
  return <>
    <div className="view-actions">{!demo && <Button onClick={() => setCreating(true)}><Plus size={17}/> New knowledge base</Button>}<Button asChild variant="outline"><Link href={root + "/documents"}>Manage documents <ArrowRight size={16}/></Link></Button></div>
    <State loading={list.loading} error={list.error} empty={!entries.length ? "Create a knowledge base to group documents by project, team, or topic." : undefined}>
      <div className="card-grid">{entries.map((item) => <article className="panel" key={item.id}><span className="feature-icon"><BookOpen size={21}/></span><h2>{item.name}</h2><p className="muted">{item.description || "No description yet."}</p></article>)}</div>
    </State>
    {creating && <Modal title="New knowledge base" close={() => { if (!busy) setCreating(false); }}><form onSubmit={create}><label>Name<input required name="name" maxLength={100}/></label><label>Description<textarea name="description" maxLength={500}/></label><Button type="submit" disabled={busy}>Create knowledge base</Button></form></Modal>}
  </>;
}

type Preview = { items: { page: number | null; content?: string; excerpt?: string }[] };
type Version = { id: string; version?: number; version_number?: number; created_at?: string; status?: string; filename?: string; original_filename?: string };
type DocAction = "preview" | "delete" | "edit" | "versions";

function Documents({ demo, base, notify, role }: ViewProps) {
  const canEdit = !demo && role !== "viewer";
  const [refresh, setRefresh] = useState(0);
  const [input, setInput] = useState("");
  const [knowledge, setKnowledge] = useState("");
  const [category, setCategory] = useState("");
  const [tags, setTags] = useState("");
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [active, setActive] = useState<{ document: KnowledgeDocument; action: DocAction }>();
  const [page, setPage] = useState(0);
  const pageSize = 30;
  const list = useResource<Items<KnowledgeDocument>>(demo ? null : base + "/documents?limit=" + pageSize + "&offset=" + page * pageSize, refresh, 8000);
  const knowledgeList = useResource<Items<Named>>(demo ? null : base + "/knowledge-bases");
  const preview = useResource<Preview>(!demo && active?.action === "preview" ? base + "/documents/" + active.document.id + "/preview" : null);
  const versions = useResource<Items<Version>>(!demo && active?.action === "versions" ? base + "/documents/" + active.document.id + "/versions" : null, refresh);
  const entries: KnowledgeDocument[] = demo ? demos : list.data?.items || [];
  const results = entries.filter((item) => [item.title, item.filename, item.category, ...(item.tags || [])].join(" ").toLowerCase().includes(input.trim().toLowerCase()));
  const activeDemo = demos.find((item) => item.id === active?.document.id);

  async function upload(files: FileList | File[], versionId?: string) {
    if (!files.length || working || demo) return;
    setWorking(true);
    const failures: string[] = [];
    let count = 0;
    for (const file of Array.from(files)) {
      try {
        const ext = file.name.includes(".") ? "." + file.name.split(".").at(-1)?.toLowerCase() : "";
        if (!accepted.split(",").includes(ext)) throw new Error("Unsupported file format.");
        if (!file.size) throw new Error("The file is empty.");
        const body = new FormData();
        body.set("file", file);
        if (knowledge && !versionId) body.set("knowledge_base_id", knowledge);
        if (category && !versionId) body.set("category", category);
        if (tags && !versionId) body.set("tags", tags);
        await api(base + "/documents" + (versionId ? "/" + versionId + "/versions" : ""), { method: "POST", body });
        count++;
      } catch (error) { failures.push(file.name + " — " + problem(error)); }
    }
    setWorking(false);
    setRefresh((value) => value + 1);
    if (failures.length) notify((count ? count + " queued. " : "") + failures.join(" "), true);
    else notify(count + (count === 1 ? " document queued." : " documents queued."));
  }

  async function action(document: KnowledgeDocument, type: "retry" | "download" | "delete") {
    const path = base + "/documents/" + document.id;
    try {
      if (type === "download") {
        const result = await api<{ url: string }>(path + "/download");
        const url = new URL(result.url);
        if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) throw new Error("The file URL is invalid.");
        window.location.assign(url.href);
      } else {
        setWorking(true);
        await api(type === "retry" ? path + "/retry" : path, { method: type === "retry" ? "POST" : "DELETE" });
        notify(type === "retry" ? "Document queued for indexing." : "Document deleted.");
        setRefresh((value) => value + 1);
        setActive(undefined);
      }
    } catch (error) { notify(problem(error), true); }
    finally { setWorking(false); }
  }

  async function updateMetadata(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    setWorking(true);
    const values = new FormData(event.currentTarget);
    try {
      await api(base + "/documents/" + id, json({ title: values.get("title"), category: values.get("category"), tags: String(values.get("tags") ?? "").split(",").map((tag) => tag.trim()).filter(Boolean) }, "PATCH"));
      setRefresh((value) => value + 1);
      setActive(undefined);
      notify("Document metadata updated.");
    } catch (error) { notify(problem(error), true); }
    finally { setWorking(false); }
  }

  return <>
    {canEdit && <section className={"panel upload-panel " + (dragging ? "dragging" : "")} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files); }}>
      <span className="feature-icon"><Upload size={23}/></span><h2>Upload documents</h2><p className="muted">Drag files here or choose files. PDF, DOCX, TXT, Markdown, CSV, and XLSX are supported.</p>
      <label className="button primary file-button">{working ? "Uploading…" : "Choose files"}<input accept={accepted} type="file" multiple disabled={working} onChange={(event) => { if (event.target.files) void upload(Array.from(event.target.files)); event.target.value = ""; }}/></label>
      <div className="form-grid"><label>Collection<select value={knowledge} onChange={(event) => setKnowledge(event.target.value)}><option value="">Default workspace library</option>{knowledgeList.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Category<input value={category} onChange={(event) => setCategory(event.target.value)} maxLength={80}/></label><label>Tags<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="Comma-separated tags" maxLength={240}/></label></div>
    </section>}
    <section className="panel">
      <div className="panel-heading"><div><h2>Document library</h2><p>{demo ? "Public sample documents" : "Original files and their indexing status"}</p></div><label><span className="sr-only">Filter documents</span><input placeholder="Filter documents…" value={input} onChange={(event) => setInput(event.target.value)} /></label></div>
      <State loading={list.loading} error={list.error} empty={!results.length ? "No documents match." : undefined}>
        <ul className="data-list document-list">{results.map((document) => <li key={document.id}>
          <div className="document-title"><FileText size={20}/><div><button type="button" className="list-title" onClick={() => setActive({ document, action: "preview" })}>{document.title}</button><small>{[document.category, date(document.created_at), ...(document.tags || [])].filter(Boolean).join(" · ")}</small>{document.error && <small>{document.error}</small>}</div></div>
          <div className="row-actions"><Status value={document.status}/>{(document.status === "processing" || document.status === "queued") && typeof document.progress === "number" && <progress aria-label="Processing progress" value={document.progress} max={100}/>}
            {!demo && <button type="button" className="icon-button" aria-label="Download original" onClick={() => void action(document, "download")}><Download size={17}/></button>}
            {canEdit && <><button type="button" className="icon-button" aria-label="Edit metadata" onClick={() => setActive({ document, action: "edit" })}><Pencil size={16}/></button><button type="button" className="icon-button" aria-label="Version history" onClick={() => setActive({ document, action: "versions" })}><History size={16}/></button><button type="button" className="icon-button" disabled={working || ["queued", "processing"].includes(document.status)} aria-label={document.status === "failed" ? "Retry processing" : "Re-index document"} onClick={() => void action(document, "retry")}><RotateCw size={16}/></button><button type="button" className="icon-button" aria-label="Delete document" onClick={() => setActive({ document, action: "delete" })}><Trash2 size={16}/></button></>}
          </div>
        </li>)}</ul>
      </State>
      {!demo && (page > 0 || entries.length >= pageSize) && <div className="view-actions"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="outline" disabled={entries.length < pageSize} onClick={() => setPage(page + 1)}>Next</Button></div>}
    </section>
    {active && <Modal title={active.action === "delete" ? "Delete document?" : active.action === "edit" ? "Edit document metadata" : active.action === "versions" ? "Version history" : active.document.title} close={() => { if (!working) setActive(undefined); }}>
      {active.action === "preview" && (demo ? <><p className="muted">{suffix(activeDemo?.page ?? null)} · Public sample</p><blockquote>{activeDemo?.excerpt}</blockquote></> : <State loading={preview.loading} error={preview.error} empty={preview.data && !preview.data.items.length ? "No indexed preview is available." : undefined}>{preview.data?.items.map((part, index) => <article className="excerpt" key={index}><small>{suffix(part.page)}</small><p>{part.content || part.excerpt}</p></article>)}<Button onClick={() => void action(active.document, "download")}>Download original</Button></State>)}
      {active.action === "delete" && <><p>This removes {active.document.title} and its indexed content.</p><Button variant="danger" disabled={working} onClick={() => void action(active.document, "delete")}>Delete document</Button></>}
      {active.action === "edit" && <form onSubmit={(event) => void updateMetadata(event, active.document.id)}><label>Title<input name="title" defaultValue={active.document.title} required maxLength={200}/></label><label>Category<input name="category" defaultValue={active.document.category} maxLength={80}/></label><label>Tags<input name="tags" defaultValue={active.document.tags?.join(", ")} maxLength={240}/></label><Button type="submit" disabled={working}>Save metadata</Button></form>}
      {active.action === "versions" && <><State loading={versions.loading} error={versions.error} empty={versions.data && !versions.data.items.length ? "No previous versions." : undefined}><ul className="data-list">{versions.data?.items.map((version) => <li key={version.id}><strong>Version {version.version_number ?? version.version ?? "—"}</strong><small>{version.filename || version.original_filename || date(version.created_at)}</small>{version.status && <Status value={version.status}/>}</li>)}</ul></State><label className="button outline file-button">Upload new version<input type="file" accept={accepted} disabled={working} onChange={(event) => { if (event.target.files) void upload(Array.from(event.target.files), active.document.id); event.target.value = ""; }}/></label></>}
    </Modal>}
  </>;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = query.match(/[\p{L}\p{N}]{3,}/gu)?.slice(0, 8) || [];
  if (!terms.length) return <>{text}</>;
  const regex = new RegExp("(" + terms.join("|") + ")", "giu");
  return <>{text.split(regex).map((chunk, index) => index % 2 ? <mark key={index}>{chunk}</mark> : chunk)}</>;
}

function SearchView({ demo, base, notify }: ViewProps) {
  const [input, setInput] = useState("");
  const [lastQuery, setLastQuery] = useState("");
  const [mode, setMode] = useState("hybrid");
  const [category, setCategory] = useState("");
  const [knowledge, setKnowledge] = useState("");
  const [document, setDocument] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<Citation[]>();
  const [source, setSource] = useState<Citation>();
  const [busy, setBusy] = useState(false);
  const docs = useResource<Items<KnowledgeDocument>>(demo ? null : base + "/documents");
  const collections = useResource<Items<Named>>(demo ? null : base + "/knowledge-bases");
  const documents = demo ? demos : docs.data?.items || [];
  const categories = demo ? filters : [...new Set(documents.map((item) => item.category).filter((item): item is string => !!item))];

  async function search(query: string) {
    const trimmed = query.trim();
    if (!trimmed || busy) return;
    setInput(trimmed);
    setBusy(true);
    setLastQuery(trimmed);
    try {
      const parameters = { category: category || undefined, knowledge_base_id: knowledge || undefined, document_ids: document ? [document] : undefined, date_from: from || undefined, date_to: to || undefined };
      if (demo) setResult(demoSearch(trimmed, parameters));
      else setResult((await api<Items<Citation>>(base + "/search", json({ query: trimmed, mode, ...parameters }))).items);
    } catch (error) { setResult(undefined); notify(problem(error), true); }
    finally { setBusy(false); }
  }

  return <>
    <section className="panel search-panel"><form onSubmit={(event) => { event.preventDefault(); void search(input); }}>
      <label className="sr-only" htmlFor="knowledge-query">Search knowledge</label><div className="search-input"><SearchIcon size={21}/><input id="knowledge-query" placeholder="Find a policy, decision, or passage…" value={input} maxLength={500} onChange={(event) => setInput(event.target.value)} required/><Button type="submit" disabled={busy || !input.trim()}>{busy ? "Searching…" : "Search"}</Button></div>
      <div className="form-grid">
        <label>Search mode<select value={mode} onChange={(event) => setMode(event.target.value)}><option value="hybrid">Hybrid</option><option value="semantic">Semantic</option><option value="keyword">Keyword</option></select></label>
        <label>Knowledge base<select value={knowledge} onChange={(event) => { setKnowledge(event.target.value); setDocument(""); }}><option value="">All collections</option>{(demo ? demoKnowledgeBases : collections.data?.items || []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Document<select value={document} onChange={(event) => setDocument(event.target.value)}><option value="">All documents</option>{documents.filter((item) => !knowledge || item.knowledge_base_id === knowledge).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>From<input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)}/></label><label>To<input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)}/></label>
      </div>
    </form>{demo && <div className="suggested search-suggestions">{suggested.map((question) => <button type="button" key={question} onClick={() => void search(question)}>{question}<ArrowRight size={15}/></button>)}</div>}</section>
    <section className="panel"><div className="panel-heading"><div><h2>Search results</h2><p>{result ? result.length + (result.length === 1 ? " match" : " matches") : "Indexed excerpts appear here."}</p></div></div>
      <State loading={busy} empty={!result?.length ? result ? "Try a different query or remove some filters." : "Enter a question or keyword to begin." : undefined}>
        <ul className="data-list search-results">{result?.map((citation, index) => <li key={citation.chunk_id || citation.document_id + index}><div><button className="list-title" type="button" onClick={() => setSource(citation)}><FileText size={18}/>{citation.title}</button><small>{suffix(citation.page)}{typeof citation.score === "number" ? " · Score " + citation.score.toFixed(3) : ""}</small><p><Highlight text={citation.excerpt} query={lastQuery}/></p></div><button type="button" className="icon-button" aria-label={"Open " + citation.title} onClick={() => setSource(citation)}><ArrowRight size={19}/></button></li>)}</ul>
      </State>
    </section>
    {source && <SourceModal current={source} close={() => setSource(undefined)} base={base} demo={demo}/>}
  </>;
}
