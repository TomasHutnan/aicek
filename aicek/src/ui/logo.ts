/** The aicek logo (9 lines, 44 columns), shown at the top of the interactive session only (cli.md#output-style). A test compares it with the artwork file. */
export const LOGO_LINES: readonly string[] = [
  "           __                      __       ",
  "          |  \\                    |  \\      ",
  "  ______   \\$$  _______   ______  | $$   __ ",
  " |      \\ |  \\ /       \\ /      \\ | $$  /  \\",
  "  \\$$$$$$\\| $$|  $$$$$$$|  $$$$$$\\| $$_/  $$",
  " /      $$| $$| $$      | $$    $$| $$   $$ ",
  "|  $$$$$$$| $$| $$_____ | $$$$$$$$| $$$$$$\\ ",
  " \\$$    $$| $$ \\$$     \\ \\$$     \\| $$  \\$$\\",
  "  \\$$$$$$$ \\$$  \\$$$$$$$  \\$$$$$$$ \\$$   \\$$",
];

export const LOGO_WIDTH = 44;
export const LOGO_HEIGHT = LOGO_LINES.length;

/**
 * The robot (10 lines, 22 columns), a small version of the hand-drawn logo: two antennae, a head with two eyes
 * and a smile, a body with a check mark on the chest (green), one arm holding a flower (red), a hook arm, two feet.
 * A test compares it with test/fixtures/robot.txt.
 */
export const ROBOT_LINES: readonly string[] = [
  "       @   @          ",
  "        ╲ ╱           ",
  "   ┌─────┴──────┐     ",
  "   │ (-)    (-) │     ",
  "   │    ╰──╯    │     ",
  " ✿ └─────┬──────┘     ",
  " │ ┌─────┴──────┐     ",
  " ╰─┤      ✓     ├─╮   ",
  "   └────────────┘     ",
  "    ╰─╯      ╰─╯      ",
];
export const ROBOT_WIDTH = 22;
export const ROBOT_HEIGHT = ROBOT_LINES.length;

const ASCII_ROBOT: Readonly<Record<string, string>> = { "┌": "+", "┐": "+", "└": "+", "┘": "+", "┴": "+", "┬": "+", "┤": "+", "├": "+", "─": "-", "│": "|", "╲": "\\", "╱": "/", "╰": "\\", "╯": "/", "╮": ")", "✓": "v", "✿": "*" };

/** The robot as spans per line: the check mark green (`ok`), the flower red (`danger`), the rest the accent tone. `ascii`: plain ASCII only. */
export function robotSpans(ascii: boolean): { text: string; tone: "accent" | "ok" | "danger" }[][] {
  return ROBOT_LINES.map((line) => {
    const out: { text: string; tone: "accent" | "ok" | "danger" }[] = [];
    for (const ch of line) {
      const tone = ch === "✓" ? "ok" : ch === "✿" ? "danger" : "accent";
      const text = ascii ? (ASCII_ROBOT[ch] ?? ch) : ch;
      const last = out[out.length - 1];
      if (last && last.tone === tone) last.text += text;
      else out.push({ text, tone });
    }
    return out;
  });
}

/** One-line mark for terminals too small for the robot. */
export const COMPACT_MARK = "[•‿•]";
export const COMPACT_MARK_ASCII = "[o_o]";

/** Room (columns, rows) for the robot next to the wordmark, then for the wordmark alone; below that the one-line mark. */
export const ROBOT_MIN_COLUMNS = ROBOT_WIDTH + 2 + LOGO_WIDTH;
export const ROBOT_MIN_ROWS = 23;
export const LOGO_MIN_COLUMNS = 46;
export const LOGO_MIN_ROWS = 24;
