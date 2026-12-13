import { AuthPage } from "@/components/auth-page";
export default async function ForgotPassword({ searchParams }: { searchParams: Promise<{ callback?: string }> }) {
  return <AuthPage mode="forgot" callback={(await searchParams).callback} />;
}
