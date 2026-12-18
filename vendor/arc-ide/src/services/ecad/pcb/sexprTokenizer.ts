/**
 * Step 1A: Lossless S-Expression Tokenizer & AST Node Helpers for `.kicad_pcb`
 * Zero fragile regex mutation: tokenizes parentheses, quoted strings, and atoms into a tree.
 */
export type SExpr = string | SExpr[];

export function tokenizeAndParseSExpr(source: string): SExpr[] {
  const root: SExpr[] = [];
  const stack: SExpr[][] = [root];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '(') {
      const list: SExpr[] = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
    } else if (ch === ')') {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (ch === '"') {
      i++;
      let strVal = '';
      while (i < len && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < len) {
          i++;
        }
        strVal += source[i];
        i++;
      }
      i++;
      stack[stack.length - 1].push(strVal);
    } else {
      let atom = '';
      while (
        i < len &&
        source[i] !== ' ' &&
        source[i] !== '\t' &&
        source[i] !== '\n' &&
        source[i] !== '\r' &&
        source[i] !== '(' &&
        source[i] !== ')'
      ) {
        atom += source[i];
        i++;
      }
      stack[stack.length - 1].push(atom);
    }
  }
  return root;
}

export function isList(node: SExpr, head?: string): node is SExpr[] {
  if (!Array.isArray(node) || node.length === 0) return false;
  return head === undefined ? true : node[0] === head;
}

export function findChild(list: SExpr[], head: string): SExpr[] | undefined {
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && item[0] === head) return item;
  }
  return undefined;
}

export function findAllChildren(list: SExpr[], head: string): SExpr[][] {
  const out: SExpr[][] = [];
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && item[0] === head) out.push(item);
  }
  return out;
}

export function isNodeHidden(node: SExpr[]): boolean {
  for (let i = 1; i < node.length; i++) {
    const item = node[i];
    if (item === 'hide') return true;
    if (Array.isArray(item) && item[0] === 'hide' && item[1] !== 'no') return true;
  }
  const eff = findChild(node, 'effects');
  if (eff) {
    for (let i = 1; i < eff.length; i++) {
      const item = eff[i];
      if (item === 'hide') return true;
      if (Array.isArray(item) && item[0] === 'hide' && item[1] !== 'no') return true;
    }
  }
  return false;
}

export function num(v: SExpr | undefined, fallback = 0): number {
  if (typeof v !== 'string') return fallback;
  const parsed = Number.parseFloat(v);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function str(v: SExpr | undefined, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
