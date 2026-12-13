import { Landing } from "@/components/landing";

export default function Home() {
  return <Landing demoEnabled={process.env.NEXT_PUBLIC_DEMO_MODE !== "false"} github={process.env.NEXT_PUBLIC_GITHUB_URL} />;
}
