import Link from "next/link";
import { Asterisk } from "lucide-react";

export function Brand({ compact = false }: { compact?: boolean }) {
  return <Link href="/" className="brand" aria-label="Jebi Knowledge AI home">
    <span className="brand-icon"><Asterisk size={22} strokeWidth={2.2} /></span>
    {!compact && <span>Jebi<span className="brand-detail"> Knowledge AI</span></span>}
  </Link>;
}
