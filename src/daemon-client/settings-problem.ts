// The daemon's word that cedia's settings file can't be read (crate::settings_health, from
// crate::desktop_settings: "parsing <path>: <serde's reason>", "<path> is not a JSON object",
// "`desktop` in <path> is not an object"), as the notification puts it: what is wrong, where,
// and what it means for runs; and the file, for the button that opens it.

export interface SettingsProblem {
  message: string;
  path?: string;
}

const AFTER = "Runs fail until it's fixed.";

export function settingsProblem(raw: string): SettingsProblem {
  // The path can hold spaces (a home folder like "/Users/Jo Lee"): up to the first settings.json.
  const path = raw.match(/(\/.*?settings\.json)/)?.[1];
  if (!path) return { message: `Cedian can't read cedia's settings: ${raw}. ${AFTER}` };
  if (raw.startsWith("`desktop` in ")) return { path, message: `settings.json can't be read: its "desktop" key isn't an object. ${AFTER}` };
  if (raw.endsWith("is not a JSON object")) return { path, message: `settings.json can't be read: it isn't a JSON object. ${AFTER}` };
  const why = raw.slice(raw.indexOf(path) + path.length).replace(/^:\s*/, "");
  const where = why.match(/ at line (\d+) column (\d+)$/);
  const reason = (where ? why.slice(0, where.index) : why).trim().replace(/\.$/, "") || "it isn't valid JSON";
  const place = where ? ` (line ${where[1]}, column ${where[2]})` : "";
  return { path, message: `settings.json can't be read${place}: ${reason}. ${AFTER}` };
}
