import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Usage left",
  description: "Remaining allowance across the AI tools on this machine.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full bg-background font-sans text-foreground">
        {children}
      </body>
    </html>
  );
}
