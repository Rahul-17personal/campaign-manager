import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Campaign Manager", description: "Salesforce campaign discovery and engagement workspace." };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}