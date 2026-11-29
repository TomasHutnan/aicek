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

/** The logo needs this much room (columns, rows) next to the rest of the start screen; below that a one-line title is used. */
export const LOGO_MIN_COLUMNS = 46;
export const LOGO_MIN_ROWS = 24;
