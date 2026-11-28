/** A problem with the config or the invocation. Always exit code 2. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
  constructor(
    message: string,
    readonly file?: string,
    readonly line?: number,
  ) {
    super(file ? `${file}${line ? `:${line}` : ""}: ${message}` : message);
  }
}

/** The tool itself failed (git missing, a child tool crashed). Always exit code 2. */
export class ToolError extends Error {
  override readonly name = "ToolError";
}

/**
 * A rule could not run on this input (tool missing, rule file unreadable or invalid, output unparseable).
 * The engine records one `notChecked` entry with this message; the verdict is not affected
 * (declare limits instead of guessing).
 */
export class NotCheckedError extends Error {
  override readonly name = "NotCheckedError";
}
