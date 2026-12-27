import type { Metadata, Viewport } from "next";
import "@fontsource-variable/anybody/standard.css";
import "@fontsource-variable/instrument-sans/standard.css";
import "./style.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://tracelens-replay.vercel.app"),
  title: "TraceLens: change one step of an AI agent and watch it come loose",
  description: "Record an AI agent, change one step, and run it again from there. Everything before that step comes from the recording.",
  openGraph: { title: "TraceLens", description: "An AI agent tied itself in a knot. Change one step and watch it come loose." },
};
export const viewport: Viewport = { themeColor: "#ff4b1f", interactiveWidget: "resizes-content" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
