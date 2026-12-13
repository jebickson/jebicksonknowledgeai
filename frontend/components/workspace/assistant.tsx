"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Markdown from "@/components/ui/markdown";
import { ArrowRight, ArrowUp, BookOpen, Copy, Download, FileText, History, Plus, RotateCcw, Sparkles, Square, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, json, saveBlob, stream, type Items, type Named } from "@/lib/api";
import { demoAnswer, demos, demoKnowledgeBases, sampleConversations, suggested, type Citation, type Conversation, type KnowledgeDocument, type Message } from "@/lib/demo";
import { date, Modal, problem, readDemo, SourceModal, Sources, State, useResource, writeDemo, type ViewProps } from "./shared";

const modes = [
  ["quick", "Quick Answer"],
  ["deep_research", "Deep Research"],
  ["document_analysis", "Document Analysis"],
  ["summarization", "Summarization"],
  ["data_analysis", "Data Analysis"],
  ["multi_agent", "Multi-Agent Mode"],
];

function conversationExport(conversation: Conversation) {
  const content = "# " + conversation.title + "\n\n" + (conversation.messages || []).map((message) =>
    "## " + (message.role === "assistant" ? "Assistant" : "Question") + "\n\n" + message.content + "\n\n" +
    (message.citations || []).map((source, index) => "[" + (source.label || index + 1) + "] " + source.title + (source.page ? " (page " + source.page + ")" : "") + "\n> " + source.excerpt).join("\n\n"),
  ).join("\n\n");
  saveBlob(new Blob([content], { type: "text/markdown" }), "conversation.md");
}

export function Assistant(props: ViewProps & { initialConversation?: string; historyOnly: boolean }) {
  return props.historyOnly ? <HistoryView {...props}/> : <Chat {...props}/>;
}

function Chat({ demo, base, root, notify, initialConversation }: ViewProps & { initialConversation?: string }) {
  const [conversationId, setConversationId] = useState(initialConversation || "");
  const [messages, setMessages] = useState<Message[]>([]);
  const [mode, setMode] = useState("quick");
  const [model, setModel] = useState("");
  const [knowledge, setKnowledge] = useState("");
  const [doc, setDoc] = useState("");
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState<Citation>();
  const [working, setWorking] = useState(false);
  const [execution, setExecution] = useState("");
  const [demoHistory, setDemoHistory] = useState(sampleConversations);
  const [dismissed, setDismissed] = useState(false);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const abort = useRef<AbortController>(null);
  const end = useRef<HTMLDivElement>(null);
  const conversation = useResource<Conversation>(!demo && initialConversation && !dismissed ? base + "/conversations/" + initialConversation : null);
  const knowledgeRequest = useResource<Items<Named>>(demo ? null : base + "/knowledge-bases");
  const docsRequest = useResource<Items<KnowledgeDocument>>(demo ? null : base + "/documents");
  const availableModels = useResource<{ items: string[]; default: string }>(demo ? null : base + "/models");
  const libraries = demo ? demoKnowledgeBases : knowledgeRequest.data?.items || [];
  const documents = (demo ? demos : docsRequest.data?.items || []).filter((document) => !knowledge || document.knowledge_base_id === knowledge);
  const history = demo ? demoHistory.find((entry) => entry.id === initialConversation) : conversation.data;
  const currentMessages = messages.length ? messages : dismissed ? [] : history?.messages || [];
  const lastQuestion = currentMessages.findLast((message) => message.role === "user")?.content;
  const filtered = { knowledge_base_id: knowledge || undefined, document_ids: doc ? [doc] : undefined };
  const latestSources = currentMessages.findLast((message) => message.citations?.length)?.citations || [];

  useEffect(() => {
    if (!demo) return;
    const timer = window.setTimeout(() => setDemoHistory(readDemo("conversations", sampleConversations)), 0);
    return () => window.clearTimeout(timer);
  }, [demo]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [currentMessages.length]);

  function newConversation() {
    setConversationId("");
    setDismissed(true);
    setMessages([]);
    setInput("");
    setExecution("");
  }

  async function submit(question: string) {
    const value = question.trim();
    if (!value || working) return;
    const controller = new AbortController();
    const questionId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    abort.current = controller;
    setWorking(true);
    setInput("");
    setExecution("Looking for relevant sources…");
    const nextMessages = [...currentMessages, { role: "user", id: questionId, content: value }];
    setMessages([...nextMessages, { role: "assistant", id: assistantId, content: "" }]);

    function updateAnswer(content: string, citations?: Citation[], messageId?: string, append = false) {
      setMessages((previous) => previous.map((message) => message.id === assistantId
        ? { ...message, id: messageId || assistantId, content: append ? message.content + content : content, citations }
        : message));
    }

    try {
      if (demo) {
        const result = demoAnswer(value, filtered);
        for (const fragment of result.answer.match(/.{1,24}(?:\s|$)|.{1,24}/gs) || []) {
          await new Promise((resolve) => window.setTimeout(resolve, 22));
          if (controller.signal.aborted) return;
          updateAnswer(fragment, undefined, undefined, true);
        }
        updateAnswer(result.answer, result.citations);
        const id = conversationId || crypto.randomUUID();
        setConversationId(id);
        const stored = readDemo("conversations", sampleConversations);
        const record = { id, title: history?.title || stored.find((entry) => entry.id === id)?.title || value.slice(0, 100), messages: [...nextMessages, { role: "assistant", id: assistantId, content: result.answer, citations: result.citations }] };
        const updated = [record, ...stored.filter((entry) => entry.id !== id)];
        setDemoHistory(updated);
        writeDemo("conversations", updated);
      } else {
        let completed = false;
        await stream(base + "/chat/stream", { ...json({ question: value, mode, model: model || undefined, conversation_id: conversationId || undefined, ...filtered }), signal: controller.signal }, (event) => {
          if (event.type === "start" && event.conversation_id) setConversationId(event.conversation_id);
          if (event.type === "event") setExecution(event.agent ? event.agent + (event.status ? " · " + event.status : "") : "Gathering evidence…");
          if (event.type === "token" && event.text) updateAnswer(event.text, undefined, undefined, true);
          if (event.type === "done") {
            completed = true;
            if (event.conversation_id) setConversationId(event.conversation_id);
            updateAnswer(event.answer || "", event.citations || [], event.message_id);
          }
          if (event.type === "error") throw new Error(event.message || "The assistant could not complete this request.");
        });
        if (!completed) throw new Error("The connection ended before the answer was saved.");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        notify(problem(error), true);
        updateAnswer("The request failed. Use Regenerate to try again.");
      }
    } finally {
      if (controller.signal.aborted) setMessages((previous) => previous.map((message) => message.id === assistantId ? { ...message, content: message.content || "Generation stopped." } : message));
      setWorking(false);
      setExecution("");
      abort.current = null;
    }
  }

  async function feedback(message: Message, rating: number) {
    try {
      if (!demo) await api(base + "/feedback", json({ message_id: message.id, rating }));
      setRatings((previous) => ({ ...previous, [message.id]: rating }));
      notify(demo ? "Sample feedback recorded for this view." : "Feedback saved.");
    } catch (error) { notify(problem(error), true); }
  }

  async function copy(content: string) {
    try { await navigator.clipboard.writeText(content); notify("Response copied."); }
    catch (error) { notify(problem(error), true); }
  }

  const exportName = history?.title || currentMessages.find((message) => message.role === "user")?.content || "Conversation";
  return <div className="assistant-layout">
    <section className="panel assistant-panel">
      <div className="assistant-toolbar"><div><Button type="button" variant="outline" onClick={newConversation} disabled={working}><Plus size={16}/> New conversation</Button><Button variant="ghost" asChild><Link href={root + "/conversations"}><History size={16}/> History</Link></Button></div>{currentMessages.length > 0 && <button className="icon-button" type="button" disabled={working} aria-label="Export conversation" onClick={() => conversationExport({ id: conversationId, title: exportName, messages: currentMessages })}><Download size={18}/></button>}</div>
      <State error={conversation.error} loading={conversation.loading}>
        <div className="messages" aria-label="Conversation messages">
          {!currentMessages.length && <div className="assistant-empty"><span className="feature-icon"><Sparkles size={25}/></span><h2>What would you like to know?</h2><p>{demo ? "Try a sample question about the workspace documents." : "Ask about the documents in your workspace."}</p>{demo && <div className="suggested">{suggested.map((question) => <button type="button" key={question} onClick={() => void submit(question)}>{question}<ArrowRight size={16}/></button>)}</div>}</div>}
          {currentMessages.map((message) => <article className={"message " + message.role} key={message.id}>
            {message.role === "assistant" && <div className="message-author"><Sparkles size={16}/><strong>Jebi</strong>{demo && <small>Sample</small>}</div>}
            <div className="markdown">{message.role === "user" ? <p>{message.content}</p> : <Markdown>{message.content || "Working…"}</Markdown>}</div>
            {!!message.citations?.length && <Sources items={message.citations} open={setSelected}/>}
            {message.role === "assistant" && message.content && !working && <div className="message-actions">
              <button type="button" className="icon-button" aria-label="Copy response" onClick={() => void copy(message.content)}><Copy size={16}/></button>
              <button type="button" className="icon-button" aria-label="Helpful response" aria-pressed={ratings[message.id] === 1} onClick={() => void feedback(message, 1)}><ThumbsUp size={16}/></button>
              <button type="button" className="icon-button" aria-label="Unhelpful response" aria-pressed={ratings[message.id] === -1} onClick={() => void feedback(message, -1)}><ThumbsDown size={16}/></button>
            </div>}
          </article>)}
          {execution && <p className="muted" role="status">{execution}</p>}
          <div ref={end}/>
        </div>
      </State>
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void submit(input); }}>
        <label className="sr-only" htmlFor="assistant-question">Ask a question</label>
        <textarea id="assistant-question" placeholder="Ask a question about your knowledge…" value={input} onChange={(event) => setInput(event.target.value)} maxLength={4000} rows={2}/>
        <div className="composer-actions">
          <label className="sr-only" htmlFor="mode">Agent mode</label><select id="mode" value={mode} onChange={(event) => setMode(event.target.value)}>{modes.map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select>
          {lastQuestion && !working && <button type="button" className="icon-button" aria-label="Regenerate response" onClick={() => void submit(lastQuestion)}><RotateCcw size={17}/></button>}
          {working ? <Button type="button" title="Stop generation" aria-label="Stop generation" onClick={() => abort.current?.abort()}><Square size={17}/></Button> : <Button type="submit" disabled={!input.trim()} aria-label="Send question"><ArrowUp size={20}/></Button>}
        </div>
      </form>
    </section>
    <aside className="assistant-aside">
      <section className="panel"><div className="panel-heading"><div><h2>Context</h2><p>Scope this answer to a source.</p></div><BookOpen size={19}/></div>
        <label>Knowledge base<select value={knowledge} onChange={(event) => { setKnowledge(event.target.value); setDoc(""); }}><option value="">All knowledge bases</option>{libraries.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</select></label>
        {!demo && availableModels.data && <label>Model<select value={model || availableModels.data.default} onChange={(event) => setModel(event.target.value)}>{availableModels.data.items.map((name) => <option key={name}>{name}</option>)}</select></label>}
        <label>Document<select value={doc} onChange={(event) => setDoc(event.target.value)}><option value="">All documents</option>{documents.map((entry) => <option value={entry.id} key={entry.id}>{entry.title}</option>)}</select></label>
      </section>
      <section className="panel"><div className="panel-heading"><div><h2>Sources</h2><p>Passages behind the latest answer.</p></div><FileText size={19}/></div>{latestSources.length ? <Sources items={latestSources} open={setSelected}/> : <p className="muted">Citations appear here after an answer.</p>}</section>
    </aside>
    {selected && <SourceModal current={selected} close={() => setSelected(undefined)} base={base} demo={demo}/>}
  </div>;
}

function HistoryView({ demo, base, root, notify }: ViewProps) {
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [demoHistory, setDemoHistory] = useState(sampleConversations);
  const [rename, setRename] = useState<Conversation>();
  const [remove, setRemove] = useState<Conversation>();
  const [busy, setBusy] = useState(false);
  const resource = useResource<Items<Conversation>>(demo ? null : base + "/conversations", refresh);
  const conversations = demo ? demoHistory : resource.data?.items || [];
  const results = conversations.filter((entry) => entry.title.toLowerCase().includes(search.trim().toLowerCase()));

  useEffect(() => {
    if (!demo) return;
    const timer = window.setTimeout(() => setDemoHistory(readDemo("conversations", sampleConversations)), 0);
    return () => window.clearTimeout(timer);
  }, [demo]);

  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entry = rename || remove;
    if (!entry) return;
    const title = String(new FormData(event.currentTarget).get("title") || "").trim();
    setBusy(true);
    try {
      if (demo) {
        const updated = rename ? demoHistory.map((item) => item.id === entry.id ? { ...item, title } : item) : demoHistory.filter((item) => item.id !== entry.id);
        setDemoHistory(updated);
        writeDemo("conversations", updated);
      } else {
        await api(base + "/conversations/" + entry.id, rename ? json({ title }, "PATCH") : { method: "DELETE" });
        setRefresh((value) => value + 1);
      }
      notify(rename ? "Conversation renamed." : "Conversation deleted.");
      setRename(undefined);
      setRemove(undefined);
    } catch (error) { notify(problem(error), true); }
    finally { setBusy(false); }
  }

  async function exportEntry(entry: Conversation) {
    try { conversationExport(demo ? entry : await api<Conversation>(base + "/conversations/" + entry.id)); }
    catch (error) { notify(problem(error), true); }
  }

  return <section className="panel"><div className="panel-heading"><form role="search"><label className="sr-only" htmlFor="search-conversations">Search conversations</label><input id="search-conversations" placeholder="Search conversations…" value={search} onChange={(event) => setSearch(event.target.value)} /></form><Button asChild><Link href={root + "/assistant"}><Plus size={16}/> New chat</Link></Button></div>
    <State loading={resource.loading} error={resource.error} empty={!results.length ? "No conversations match." : undefined}>
      <ul className="data-list">{results.map((entry) => <li key={entry.id}>
        <div><Link className="list-title" href={root + "/assistant?conversation=" + encodeURIComponent(entry.id)}>{entry.title}</Link><small>{entry.created_at ? date(entry.created_at) : demo ? "Sample conversation" : ""}</small></div>
        <div className="row-actions"><Button variant="ghost" onClick={() => setRename(entry)}>Rename</Button><button className="icon-button" aria-label={"Export " + entry.title} onClick={() => void exportEntry(entry)}><Download size={16}/></button><button className="icon-button" aria-label={"Delete " + entry.title} onClick={() => setRemove(entry)}><Trash2 size={16}/></button></div>
      </li>)}</ul>
    </State>
    {(rename || remove) && <Modal title={rename ? "Rename conversation" : "Delete conversation?"} close={() => { if (!busy) { setRename(undefined); setRemove(undefined); } }}>
      <form onSubmit={change}>
        {rename ? <label>Title<input name="title" defaultValue={rename.title} required maxLength={120}/></label> : <p>This conversation and its messages will be deleted.</p>}
        <Button type="submit" variant={rename ? "primary" : "danger"} disabled={busy}>{rename ? "Save title" : "Delete conversation"}</Button>
      </form>
    </Modal>}
  </section>;
}
