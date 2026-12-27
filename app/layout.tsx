import type { Metadata, Viewport } from "next";
import "@fontsource/b612/400.css";
import "@fontsource/b612/700.css";
import "@fontsource/b612-mono/400.css";
import "./style.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://tracelens-replay.vercel.app"),
  title: "TraceLens: replay an AI agent with one step changed",
  description: "Record an AI agent, change one step, and run it again from there. Everything before that step comes from the recording.",
  openGraph: { title: "TraceLens", description: "Change one step of an agent's run and watch the rest again." },
};
export const viewport: Viewport = { themeColor: "#ff4f00" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
