export type Citation = { label?: string | number; document_id: string; title: string; page: number | null; excerpt: string; score?: number; chunk_id?: string };
export type KnowledgeDocument = { id: string; title: string; filename?: string; status: string; category?: string; tags?: string[]; created_at?: string; knowledge_base_id?: string; size_bytes?: number; progress?: number; version?: number; error?: string };
export type Message = { id: string; role: string; content: string; citations?: Citation[] };
export type Conversation = { id: string; title: string; messages?: Message[]; created_at?: string };

export const demos = [
  {
    id: "handbook", title: "Employee Handbook", filename: "employee-handbook.pdf", category: "People",
    status: "ready", tags: ["Onboarding", "People"], knowledge_base_id: "operations", created_at: "2026-05-12", page: 4,
    excerpt: "New hires spend their first week completing security training, setting up accounts, meeting their manager, and booking three introductory meetings. Managers schedule a 30-day check-in.",
    topics: /onboard|hire|training|employee|week|start|account|manager/i,
    answer: "New hires should complete security training, set up their accounts, meet their manager, and book three introductory meetings in their first week. Managers schedule a 30-day check-in.",
  },
  {
    id: "security", title: "Security Playbook", filename: "security-playbook.md", category: "Security",
    status: "ready", tags: ["Security", "Policy"], knowledge_base_id: "operations", created_at: "2026-05-15", page: null,
    excerpt: "Report suspected security incidents to the incident channel immediately. Record the time, systems affected, and initial observations. The on-call lead confirms severity and assigns an incident commander.",
    topics: /incident|secur|threat|risk|report|escalat|role|triage|respons/i,
    answer: "Report the issue immediately in the incident channel and record the time, affected systems, and initial observations. The on-call lead confirms severity and assigns an incident commander.",
  },
  {
    id: "launch", title: "Product Launch Brief", filename: "product-launch-brief.docx", category: "Product",
    status: "ready", tags: ["Product", "Roadmap"], knowledge_base_id: "product", created_at: "2026-05-20", page: null,
    excerpt: "The knowledge search launch starts with a two-week pilot for five teams. Success criteria are 70% weekly adoption and an average answer rating of 4 out of 5. General rollout follows a pilot review.",
    topics: /launch|pilot|success|metric|product|roadmap|rollout|adoption/i,
    answer: "The launch starts with a two-week pilot across five teams. The targets are 70% weekly adoption and an average answer rating of 4 out of 5. A pilot review precedes the general rollout.",
  },
  {
    id: "usage", title: "Workspace Usage", filename: "workspace-usage.csv", category: "Analytics",
    status: "ready", tags: ["Usage", "Data"], knowledge_base_id: "product", created_at: "2026-05-25", page: null,
    excerpt: "Across six sample weeks, workspace query counts were 24, 38, 30, 52, 61, and 74. Projects, policies, and incident procedures were the three most frequently searched categories.",
    topics: /usage|data|chart|trend|stat|average|quer|dataset|count|week|analy/i,
    answer: "Sample query counts grew from 24 in week one to 74 in week six, with one decline in week three. The six-week average was 46.5 queries.",
  },
] satisfies (KnowledgeDocument & { excerpt: string; page: number | null; topics: RegExp; answer: string })[];

export const suggested = [
  "What should new hires do in their first week?",
  "How do I report a security incident?",
  "What are the product pilot success criteria?",
];

export const demoKnowledgeBases = [
  { id: "operations", name: "Team operations", description: "People policies and security procedures." },
  { id: "product", name: "Product intelligence", description: "Launch plans and sample workspace data." },
];

export function demoSearch(query: string, filters: { category?: string; knowledge_base_id?: string; document_ids?: string[]; date_from?: string; date_to?: string } = {}): Citation[] {
  const terms = query.trim().toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const stop = new Set(["what", "the", "are", "should", "how", "their", "does", "can", "and", "from", "for", "with", "this"]);
  const relevant = terms.filter((term) => !stop.has(term));
  return demos.flatMap((doc) => {
    if ((filters.category && doc.category !== filters.category) ||
        (filters.knowledge_base_id && doc.knowledge_base_id !== filters.knowledge_base_id) ||
        (filters.document_ids?.length && !filters.document_ids.includes(doc.id)) ||
        (filters.date_from && doc.created_at < filters.date_from) ||
        (filters.date_to && doc.created_at > filters.date_to)) return [];
    const content = [doc.title, doc.category, doc.excerpt, ...doc.tags].join(" ").toLowerCase();
    const matches = relevant.filter((term) => content.includes(term)).length;
    const score = Math.min(.99, (doc.topics.test(query) ? .5 : 0) + matches * .14);
    return score >= .28 ? [{ document_id: doc.id, title: doc.title, page: doc.page, excerpt: doc.excerpt, score }] : [];
  }).sort((a, b) => b.score - a.score);
}

export function demoAnswer(question: string, filters?: Parameters<typeof demoSearch>[1]) {
  const citations = demoSearch(question, filters).slice(0, /compar|across|summari[sz]e/i.test(question) ? 3 : 1)
    .map((citation, index) => ({ ...citation, label: index + 1 }));
  const answer = citations.map((citation) => {
    const doc = demos.find((item) => item.id === citation.document_id);
    return doc ? doc.answer + " [" + citation.label + "]" : "";
  }).join("\n\n");
  return { answer: answer || "The sample knowledge base does not contain enough evidence to answer this question. Try a question about onboarding, security incidents, the product pilot, or workspace usage.", citations };
}

export const sampleConversations: Conversation[] = suggested.slice(0, 2).map((question, index) => {
  const answer = demoAnswer(question);
  return { id: "sample-" + index, title: question, messages: [
    { id: "sample-q-" + index, role: "user", content: question },
    { id: "sample-a-" + index, role: "assistant", content: answer.answer, citations: answer.citations },
  ] };
});

export const workforce = [
  { id: "supervisor", name: "Supervisor", description: "Chooses an execution path for the request." },
  { id: "retrieval", name: "Retrieval", description: "Finds relevant passages in authorized documents." },
  { id: "research", name: "Research", description: "Organizes evidence across available sources." },
  { id: "analysis", name: "Analysis", description: "Examines evidence and structured information." },
  { id: "summary", name: "Summary", description: "Condenses source material into key points." },
  { id: "verification", name: "Verification", description: "Reviews claims against source excerpts." },
  { id: "response", name: "Response", description: "Presents the answer with source citations." },
  { id: "report", name: "Report", description: "Structures findings into a downloadable report." },
];

export const demoUsage = [24, 38, 30, 52, 61, 74].map((count, index) => ({ label: "Week " + (index + 1), count }));
export const demoExecutions = [
  { id: "demo-quick", status: "completed", mode: "quick", question: suggested[0], duration_ms: 1280, tokens: 480, events: [{ agent: "Supervisor", status: "completed", duration_ms: 100 }, { agent: "Retrieval", status: "completed", duration_ms: 260 }, { agent: "Response", status: "completed", duration_ms: 920 }] },
  { id: "demo-research", status: "completed", mode: "research", question: suggested[2], duration_ms: 4120, tokens: 1220, events: [{ agent: "Supervisor", status: "completed", duration_ms: 130 }, { agent: "Retrieval", status: "completed", duration_ms: 420 }, { agent: "Research", status: "completed", duration_ms: 1050 }, { agent: "Verification", status: "completed", duration_ms: 1850 }, { agent: "Response", status: "completed", duration_ms: 670 }] },
];
