import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Jebi Knowledge AI", template: "%s | Jebi Knowledge AI" },
  description: "Search your knowledge, ask document-grounded questions, and follow the sources behind every answer.",
  icons: { icon: "/icon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" data-scroll-behavior="smooth"><body>{children}</body></html>;
}
