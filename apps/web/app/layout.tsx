import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { SITE_METADATA } from "../lib/site-metadata";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = SITE_METADATA;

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
