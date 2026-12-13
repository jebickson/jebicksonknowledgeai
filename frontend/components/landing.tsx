"use client";

import Link from "next/link";
import { useState } from "react";
import { Activity, ArrowDown, ArrowDownRight, ArrowRight, ArrowUp, ArrowUpRight, AudioLines, BookOpen, CircleCheck, Database, FileChartColumn, FileText, Github, Layers3, LibraryBig, ListFilter, Network, Search, ShieldCheck, Sparkles, Waypoints } from "lucide-react";
import { Brand } from "./brand";
import { Button } from "./ui/button";
import { demoAnswer, suggested, workforce } from "@/lib/demo";

const features = [
  { icon: Search, title: "Hybrid search", detail: "Find passages using meaning and exact keywords across your workspace." },
  { icon: FileText, title: "Source-backed answers", detail: "Read the original passage and page behind a citation." },
  { icon: Waypoints, title: "Purpose-built agents", detail: "Route simple questions and detailed research through different workflows." },
  { icon: FileChartColumn, title: "Reports and analysis", detail: "Turn source material and structured datasets into shareable findings." },
  { icon: LibraryBig, title: "Document libraries", detail: "Organize documents into knowledge bases with metadata and version history." },
  { icon: ShieldCheck, title: "Private workspaces", detail: "Keep documents and conversations within authorized teams." },
];

export function Landing({ demoEnabled, github }: { demoEnabled: boolean; github?: string }) {
  const [selected, setSelected] = useState(0);
  const sample = demoAnswer(suggested[selected]);
  return <div className="landing">
    <header className="landing-header">
      <div className="site-container header-inner">
        <Brand />
        <nav aria-label="Main navigation" className="landing-nav"><a href="#features">Features</a><a href="#workflow">How it works</a><a href="#architecture">Architecture</a></nav>
        <div className="header-actions"><Link href="/login">Log in</Link><Button asChild><Link href="/register">Get started <ArrowUpRight size={15} /></Link></Button></div>
      </div>
    </header>
    <main>
      <section className="site-container hero">
        <div className="hero-copy">
          <span className="eyebrow"><span />DOCUMENT-GROUNDED AI WORKSPACE</span>
          <h1>Answers rooted in <em>your knowledge.</em></h1>
          <p>Bring your team’s documents, search, and research into one workspace. Ask a question and follow the sources behind the answer.</p>
          <div className="hero-actions">
            <Button asChild><Link href={demoEnabled ? "/demo" : "/register"}>{demoEnabled ? "Try the demo" : "Create workspace"} <ArrowRight size={18} /></Link></Button>
            <Button variant="outline" asChild><a href="#workflow">See how it works <ArrowDown size={16} /></a></Button>
          </div>
        </div>
        <div className="preview-frame">
          <div className="preview-window">
            <div className="preview-bar"><div className="preview-dots"><i /><i /><i /></div><span>Knowledge workspace</span><span className="preview-live"><i /> Sample preview</span></div>
            <div className="preview-body">
              <aside className="preview-sidebar" aria-label="Product preview navigation"><span className="preview-brand"><Sparkles size={15} /> Jebi</span><span><Activity size={14} /> Overview</span><span className="active"><Sparkles size={14} /> Assistant</span><span><BookOpen size={14} /> Library</span><span><Search size={14} /> Search</span><span><Network size={14} /> Agents</span></aside>
              <div className="preview-main">
                <div className="preview-label"><Sparkles size={14} /> AI Assistant</div>
                <p className="preview-question">{suggested[selected]}</p>
                <p className="preview-answer">{sample.answer.replace(/ \[\d+\]/g, "")}</p>
                {sample.citations.slice(0, 1).map((citation) => <div className="preview-source" key={citation.document_id}><FileText size={15} /><div><strong>{citation.title}</strong><small>{citation.page ? "Page " + citation.page + " · " : ""}Sample source</small></div><ArrowUpRight size={13} /></div>)}
                <div className="preview-controls" aria-label="Sample questions">{suggested.map((question, index) => <button type="button" key={question} className={selected === index ? "active" : ""} aria-pressed={selected === index} onClick={() => setSelected(index)}>{["Onboarding", "Security", "Product"][index]}</button>)}</div>
              </div>
            </div>
          </div>
          <span className="preview-caption"><span><Layers3 size={15} /> Interactive product preview</span><ArrowDownRight size={18} /></span>
        </div>
      </section>
      <section className="site-container landing-section" id="features">
        <div className="section-title"><div><span className="eyebrow"><span /> FEATURES</span><h2>Your team’s knowledge, within reach.</h2></div><p>From the first upload to the final citation, keep your team’s work connected to the documents it relies on.</p></div>
        <div className="feature-grid">{features.map(({ icon: Icon, title, detail }) => <article key={title}><span className="feature-icon"><Icon size={22} /></span><h3>{title}</h3><p>{detail}</p></article>)}</div>
      </section>
      <section className="work-section" id="workflow"><div className="site-container landing-section">
        <div className="section-title"><div><span className="eyebrow"><span /> WORKFLOW</span><h2>From documents to decisions.</h2></div></div>
        <div className="workflow-grid">{[
          { icon: BookOpen, title: "Build a knowledge base", description: "Upload PDFs, Word files, notes, or spreadsheets. The workspace extracts, chunks, and indexes their contents." },
          { icon: Sparkles, title: "Ask a question", description: "Search a specific collection or choose an assistant mode for quick answers, research, or data analysis." },
          { icon: CircleCheck, title: "Review the evidence", description: "Read the referenced excerpts, open the source document, and export the findings you want to share." },
        ].map(({ icon: Icon, title, description }) => <article key={title}><Icon size={23} /><h3>{title}</h3><p>{description}</p></article>)}</div>
      </div></section>
      <section className="site-container landing-section architecture" id="architecture">
        <div className="section-title"><div><span className="eyebrow"><span /> ARCHITECTURE</span><h2>Specialized agents, shared evidence.</h2></div><p>The supervisor selects an execution path. Agents retrieve, analyze, and verify source material as needed.</p></div>
        <div className="architecture-grid">{workforce.map((agent) => <article key={agent.id}><Network size={17} /><h3>{agent.name}</h3><p>{agent.description}</p></article>)}</div>
        <div className="tech-strip"><span><Layers3 size={16} /> Next.js</span><span><ListFilter size={16} /> FastAPI</span><span><Waypoints size={16} /> LangGraph</span><span><Database size={16} /> Supabase + pgvector</span><span><AudioLines size={16} /> Gemini / OpenAI</span></div>
      </section>
      <section className="site-container landing-section"><div className="section-title"><div><span className="eyebrow"><span /> USE CASES</span><h2>Find what the team already knows.</h2></div></div><div className="workflow-grid">{[
        ["People and operations", "Answer onboarding and policy questions from the employee handbook."],
        ["Security and support", "Look up response procedures and compare the sources behind a decision."],
        ["Product and research", "Review launch notes, ask questions about usage, and create reports."],
      ].map(([title, detail]) => <article key={title}><h3>{title}</h3><p>{detail}</p></article>)}</div></section>
      <div className="site-container landing-cta"><div><h2>Explore a sample workspace.</h2><p>Try the assistant, search the library, and open the source behind each answer.</p></div><Button asChild><Link href={demoEnabled ? "/demo" : "/register"}>{demoEnabled ? "Try the demo" : "Create workspace"} <ArrowUp size={17} /></Link></Button></div>
    </main>
    <footer className="site-container landing-footer"><Brand /><span>Developed by Jebickson</span><div><Link href={demoEnabled ? "/demo/help" : "/workspace/help"}>Help</Link>{github && <a href={github} target="_blank" rel="noreferrer"><Github size={16} /> GitHub</a>}</div></footer>
  </div>;
}
