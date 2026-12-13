import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthPage } from "@/components/auth-page";
import { emailLinkType } from "@/lib/auth-links";
import { emailLinkCookie } from "@/lib/auth-server";

export default async function ConfirmEmailLink() {
  const pending = (await cookies()).get(emailLinkCookie)?.value;
  const flow = emailLinkType(pending?.split(".")[0] ?? null);
  if (!flow) redirect("/login?callback=expired");
  return <AuthPage mode="confirm" flow={flow} />;
}
