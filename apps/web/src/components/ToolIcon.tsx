import type { ToolIcon as Icon } from "../state/session-state";

const GLYPHS: Record<Icon, string> = {
  terminal: "$",
  read: "R",
  edit: "✎",
  search: "⌕",
  fetch: "↓",
  think: "…",
  other: "•",
};

export function ToolIcon({ icon }: { icon: Icon }) {
  return (
    <span className={`tool-icon tool-icon-${icon}`} aria-hidden>
      {GLYPHS[icon]}
    </span>
  );
}
