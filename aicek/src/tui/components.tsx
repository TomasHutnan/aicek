/** Ink painting of the pure screen lines (screens.ts). No state, no decisions: spans in, <Text> out. */
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { TONE_STYLE, type Span } from "../ui/theme.js";
import type { Line } from "../ui/render-pretty.js";

function SpanText({ span, color }: { span: Span; color: boolean }): ReactElement {
  const st = span.tone ? TONE_STYLE[span.tone] : undefined;
  const bold = span.bold === true || st?.bold === true;
  return (
    <Text
      {...(color && st?.color ? { color: st.color } : {})}
      {...(color && st?.background ? { backgroundColor: st.background } : {})}
      {...(bold ? { bold: true } : {})}
      {...(st?.dim ? { dimColor: true } : {})}
      {...(st?.underline ? { underline: true } : {})}
    >
      {span.text}
    </Text>
  );
}

/** One screen line: never wraps (the screen builders already wrapped to the width), an empty line keeps its row. */
export function LineView({ line, color }: { line: Line; color: boolean }): ReactElement {
  if (line.length === 0) return <Text> </Text>;
  return (
    <Text wrap="truncate-end">
      {line.map((span, i) => (
        <SpanText key={i} span={span} color={color} />
      ))}
    </Text>
  );
}

export function Lines({ lines, color }: { lines: readonly Line[]; color: boolean }): ReactElement {
  return (
    <Box flexDirection="column">
      {lines.map((l, i) => (
        <LineView key={i} line={l} color={color} />
      ))}
    </Box>
  );
}
