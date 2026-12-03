/* Decorative Living Geometry graphics. Display only: each is hidden from assistive
   technology and repeats a value that is already present as text beside it. */

const glyphs: Record<string, string> = {
  "0": "01110100011000110001100011000101110",
  "1": "00100011000010000100001000010001110",
  "2": "01110100010000100010001000100011111",
  "3": "11110000010000101110000010000111110",
  "4": "00010001100101010010111110001000010",
  "5": "11111100001111000001000011000101110",
  "6": "00110010001000011110100011000101110",
  "7": "11111000010001000100010000100001000",
  "8": "01110100011000101110100011000101110",
  "9": "01110100011000101111000010001001100",
  ":": "000000010000010000000",
};

export function DotMatrix({text, className}: {text: string; className?: string}) {
  const pitch = 6;
  const dots: {x: number; y: number; lit: boolean}[] = [];
  let column = 0;
  for (const character of text) {
    const glyph = glyphs[character];
    if (!glyph) continue;
    const width = glyph.length / 7;
    for (let index = 0; index < glyph.length; index += 1) {
      dots.push({x: (column + index % width) * pitch + 3, y: Math.floor(index / width) * pitch + 3, lit: glyph[index] === "1"});
    }
    column += width + 1;
  }
  if (!dots.length) return null;
  const width = (column - 1) * pitch;
  return <svg className={className} viewBox={`0 0 ${width} 42`} width={width} height="42" aria-hidden="true" focusable="false">
    {dots.map((dot, index) => <circle key={index} cx={dot.x} cy={dot.y} r={dot.lit ? 2.3 : 1.5} fill="currentColor" opacity={dot.lit ? 1 : .1} />)}
  </svg>;
}

/* One tick per recorded class; larger totals are drawn proportionally on 60 ticks. */
export function TickRing({on, total, className}: {on: number; total: number; className?: string}) {
  if (total <= 0) return null;
  const ticks = total <= 72 ? total : 60;
  const lit = total <= 72 ? on : Math.round(on / total * 60);
  return <svg className={className} viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth={ticks > 40 ? 1.5 : 2} strokeLinecap="round">
    {Array.from({length: ticks}, (_, index) => <path key={index} d="M24 3.5v6" opacity={index < lit ? 1 : .16}
      transform={`rotate(${(index * 360 / ticks).toFixed(2)} 24 24)`} />)}
  </svg>;
}
