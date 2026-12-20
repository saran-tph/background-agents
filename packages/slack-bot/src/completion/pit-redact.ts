const TOKEN_SHAPES: readonly RegExp[] = [
  /sk-or-v1-[A-Za-z0-9]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
];

export function redactTokenShapes(text: string): string {
  return TOKEN_SHAPES.reduce((acc, re) => acc.replace(re, "[redacted]"), text);
}
