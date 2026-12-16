type Level = "debug" | "info" | "warn" | "error";

const priorities: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const configured = (process.env.LOG_LEVEL ?? "info") as Level;

export function log(level: Level, message: string, context: Record<string, unknown> = {}) {
  if (priorities[level] < (priorities[configured] ?? 20)) return;
  const entry = { timestamp: new Date().toISOString(), level, message, ...context };
  const output = JSON.stringify(entry);
  if (level === "error") console.error(output);
  else if (level === "warn") console.warn(output);
  else console.log(output);
}