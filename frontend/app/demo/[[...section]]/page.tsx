import { notFound } from "next/navigation";
import { Workspace } from "@/components/workspace/workspace";
import { knownSection, type Section } from "@/lib/sections";

export default async function Demo({ params, searchParams }: { params: Promise<{ section?: string[] }>; searchParams: Promise<{ conversation?: string }> }) {
  const parts = (await params).section ?? [];
  const section = parts[0] || "dashboard";
  if (process.env.NEXT_PUBLIC_DEMO_MODE === "false" || parts.length > 1 || !knownSection(section)) notFound();
  const { conversation } = await searchParams;
  return <Workspace key={section + (conversation || "")} section={section as Section} demo initialConversation={conversation} />;
}
