import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Link Necromancer",
  description: "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.",
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#0F1113",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={fontVariables}>
      <body className="min-h-dvh bg-ground font-sans text-base text-ink antialiased">{children}</body>
    </html>
  );
}
