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
