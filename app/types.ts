export type Json = unknown;
export type Step = {
  i: number; kind: "model" | "tool"; name: string; input: Json; output: Json;
  error: { type: string; message: string } | null; writes: boolean;
  source: "live" | "replayed" | "edited" | "blocked"; ms: number; tokens_in: number; tokens_out: number;
};
export type Trace = { id: string; name: string; params: Record<string, Json>; steps: Step[]; status: string; result: Json; reason: string | null };
export type Row = { state: "same" | "changed" | "added" | "removed"; a: number | null; b: number | null };
export type Run = { trace: Trace; findings: { step: number; rule: string; text: string }[]; spent: { live: number; replayed: number }; solved: boolean; diff?: Row[] };
export type Scenario = { title: string; task: string; goal: string; instructions: string };
export type Info = { real: string | null; scenarios: Record<string, Scenario> };
export type Change = { step?: number; output?: Json; input?: Json; instructions?: string };
