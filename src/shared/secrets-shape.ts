const TOKENS = String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})`;
const KEY = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`;

/** Values that look like a key or token. */
export const SECRET_VALUE = new RegExp(`${TOKENS}|${KEY}`);

/** The same, taking a whole private key and not only its first line. */
const SECRET_VALUES = new RegExp(String.raw`${TOKENS}|${KEY}[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`, "g");

/** Replaces anything shaped like a key or token with [secret]. */
export const scrub = (s: string): string => s.replace(SECRET_VALUES, "[secret]");
