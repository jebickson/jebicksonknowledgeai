import { AuthPage } from "@/components/auth-page";
export default async function Login({ searchParams }: { searchParams: Promise<{ callback?: string }> }) {
  return <AuthPage mode="login" callback={(await searchParams).callback} />;
}
