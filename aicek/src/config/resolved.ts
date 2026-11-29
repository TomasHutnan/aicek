/** `aicek config`: the resolved config and the CI outputs derived from it. Pure. */
import { stringify } from "yaml";
import { canonicalJson } from "../report/canonical.js";
import type { AicekConfig } from "./schema.js";

/** `key=value` lines for $GITHUB_OUTPUT. Values are enums, booleans and format names, never repo text. */
export function githubOutputLines(c: AicekConfig): string[] {
  const verify = [...c.output.formats];
  if (c.ci.pr_comment !== "never" && !verify.includes("md")) verify.push("md");
  if (c.ci.sarif_upload && !verify.includes("sarif")) verify.push("sarif");
  return [
    `pr_comment=${c.ci.pr_comment}`,
    `sarif_upload=${c.ci.sarif_upload}`,
    `annotations=${c.ci.annotations}`,
    `formats=${c.output.formats.join(",")}`,
    `verify_formats=${verify.join(",")}`,
  ];
}

export function renderResolved(c: AicekConfig, json: boolean): string {
  const value = JSON.parse(canonicalJson(c)) as unknown;
  return json ? canonicalJson(c) + "\n" : stringify(value);
}
