import { Landing } from "@/components/landing";
import { AuthLinkFallback } from "@/components/auth-link-fallback";

export default function Home() {
  return <><AuthLinkFallback /><Landing demoEnabled={process.env.NEXT_PUBLIC_DEMO_MODE !== "false"} github={process.env.NEXT_PUBLIC_GITHUB_URL} /></>;
}
