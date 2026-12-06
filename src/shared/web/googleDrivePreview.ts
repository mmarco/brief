export type DrivePreview =
  | { kind: 'image'; grantId: string; url: string; label: string }
  | { kind: 'cells'; grantId: string; rows: string[][]; label: string }
  | { kind: 'unavailable'; reason: string };
