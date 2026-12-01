// Static spatial index over axis-aligned boxes (a median-split bounding volume
// hierarchy), used to avoid comparing every shape with every other one.

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Node extends Box {
  /** Indices of the boxes in a leaf; empty for inner nodes. */
  items: number[];
  children: Node[];
}

const LEAF_SIZE = 8;

export class BoxIndex {
  private readonly root: Node | null;

  constructor(private readonly boxes: readonly Box[]) {
    this.root = boxes.length > 0 ? this.build(boxes.map((_, i) => i), true) : null;
  }

  private build(items: number[], splitX: boolean): Node {
    const node: Node = {
      minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, items: [], children: [],
    };
    for (const i of items) {
      const b = this.boxes[i];
      if (b.minX < node.minX) node.minX = b.minX;
      if (b.minY < node.minY) node.minY = b.minY;
      if (b.maxX > node.maxX) node.maxX = b.maxX;
      if (b.maxY > node.maxY) node.maxY = b.maxY;
    }
    if (items.length <= LEAF_SIZE) {
      node.items = items;
      return node;
    }
    const center = splitX
      ? (i: number) => this.boxes[i].minX + this.boxes[i].maxX
      : (i: number) => this.boxes[i].minY + this.boxes[i].maxY;
    items.sort((a, b) => center(a) - center(b));
    const half = items.length >> 1;
    node.children = [
      this.build(items.slice(0, half), !splitX),
      this.build(items.slice(half), !splitX),
    ];
    return node;
  }

  /** Indices, in ascending order, of the boxes that overlap or touch the query box. */
  query(q: Box): number[] {
    const found: number[] = [];
    const overlaps = (b: Box) => b.minX <= q.maxX && b.maxX >= q.minX && b.minY <= q.maxY && b.maxY >= q.minY;
    const stack = this.root ? [this.root] : [];
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (!overlaps(node)) continue;
      for (const i of node.items) {
        if (overlaps(this.boxes[i])) found.push(i);
      }
      stack.push(...node.children);
    }
    return found.sort((a, b) => a - b);
  }
}
