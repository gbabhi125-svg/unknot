import type { Metadata, Viewport } from "next";
import "@fontsource-variable/anybody/standard.css";
import "@fontsource-variable/instrument-sans/standard.css";
import "./style.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://tracelens-replay.vercel.app"),
  title: "TraceLens: see where your AI agent went wrong, and fix it",
  description: "Paste the log of any AI agent to see where it went wrong. Or record one, change a step, and run it again from there.",
  openGraph: { title: "TraceLens", description: "See where your AI agent went wrong. Cut the run there, change one step, and watch it fix itself." },
};
export const viewport: Viewport = { themeColor: "#ff4b1f", interactiveWidget: "resizes-content" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
