import { Activity, Bell, BookOpen, Bot, CircleHelp, FileBarChart2, Files, History, LayoutDashboard, ListChecks, Search, Settings, ShieldCheck, UserRound } from "lucide-react";

export const sections = [
  { key: "dashboard", name: "Overview", icon: LayoutDashboard, group: "Workspace", description: "Monitor your knowledge, activity, and workspace health." },
  { key: "assistant", name: "AI Assistant", icon: Bot, group: "Workspace", description: "Ask questions and review answers alongside their sources." },
  { key: "knowledge", name: "Knowledge Base", icon: BookOpen, group: "Workspace", description: "Group related document collections by team or topic." },
  { key: "documents", name: "Documents", icon: Files, group: "Workspace", description: "Upload, preview, and manage source documents." },
  { key: "search", name: "Semantic Search", icon: Search, group: "Workspace", description: "Find relevant passages across your knowledge base." },
  { key: "agents", name: "Agent Studio", icon: Activity, group: "Intelligence", description: "Explore the agents handling your retrieval and research workflows." },
  { key: "executions", name: "Execution History", icon: ListChecks, group: "Intelligence", description: "Inspect workflow statuses, timings, and events." },
  { key: "conversations", name: "Conversations", icon: History, group: "Intelligence", description: "Browse, rename, and export your previous conversations." },
  { key: "reports", name: "Reports", icon: FileBarChart2, group: "Intelligence", description: "Create and export grounded research and summaries." },
  { key: "analytics", name: "Analytics", icon: Activity, group: "Intelligence", description: "Review usage and explore structured datasets." },
  { key: "notifications", name: "Notifications", icon: Bell, group: "Account", description: "Review updates from your workspace." },
  { key: "profile", name: "Profile", icon: UserRound, group: "Account", description: "Manage your display name and account information." },
  { key: "settings", name: "Settings", icon: Settings, group: "Account", description: "Manage workspace and interface preferences." },
  { key: "admin", name: "Administration", icon: ShieldCheck, group: "Account", description: "Manage members, permissions, and workspace activity." },
  { key: "help", name: "Help and Docs", icon: CircleHelp, group: "Account", description: "Learn to use documents, citations, and agents." },
] as const;

export type Section = typeof sections[number]["key"];
export const knownSection = (key: string) => sections.some((item) => item.key === key);
