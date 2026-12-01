export type PaperSize = 'a4' | 'a3';
export type Orientation = 'portrait' | 'landscape';

/** Portrait width and height of each paper size in mm. */
const PAPER_MM: Record<PaperSize, [number, number]> = {
  a4: [210, 297],
  a3: [297, 420],
};

export function pageSize(paper: PaperSize, orientation: Orientation): { w: number; h: number } {
  const [short, long] = PAPER_MM[paper];
  return orientation === 'portrait' ? { w: short, h: long } : { w: long, h: short };
}
