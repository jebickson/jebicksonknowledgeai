import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Workspace } from "@/components/workspace/workspace";
import { accessCookie } from "@/lib/auth-server";
import { knownSection, type Section } from "@/lib/sections";

export default async function Live({ params, searchParams }: { params: Promise<{ section?: string[] }>; searchParams: Promise<{ conversation?: string }> }) {
  const parts = (await params).section ?? [];
  const section = parts[0] || "dashboard";
  if (parts.length > 1 || !knownSection(section)) notFound();
  if (!(await cookies()).has(accessCookie)) redirect("/login");
  const { conversation } = await searchParams;
  return <Workspace key={section + (conversation || "")} section={section as Section} initialConversation={conversation} />;
}
