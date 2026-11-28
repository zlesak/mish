/**
 * Browser family and major version from User-Agent (FE-07: "prohlížeč"), the only part of the header that is logged.
 * Order matters: Edge and Opera also say Chrome, Chrome also says Safari.
 */
const RULES: readonly (readonly [string, RegExp])[] = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /\bOPR\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//],
];

export interface Browser {
  readonly name: string;
  readonly version?: string;
}

export function browserOf(userAgent: string | undefined): Browser {
  if (userAgent === undefined) return { name: 'Other' };
  for (const [name, pattern] of RULES) {
    const match = pattern.exec(userAgent);
    if (match?.[1] !== undefined) return { name, version: match[1] };
  }
  return { name: 'Other' };
}
