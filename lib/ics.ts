// The one way this app writes an iCalendar (RFC 5545) line: text escaped, lines over 75 octets folded, CRLF line ends.
export const icsText = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n").replace(/[\u0000-\u001f\u007f]/g, " ");
const fold = (line: string) => {
  const out: string[] = [];
  let rest = Buffer.from(line);
  while (rest.length > 75) {
    let cut = out.length ? 74 : 75;
    while ((rest[cut] & 0xc0) === 0x80) cut--;  // never inside a character
    out.push(rest.subarray(0, cut).toString());
    rest = rest.subarray(cut);
  }
  out.push(rest.toString());
  return out.join("\r\n ");
};
export const icsFile = (lines: readonly string[]) => lines.map(fold).join("\r\n") + "\r\n";
/** 20261230T043000Z */
export const icsMoment = (at: Date) => at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
