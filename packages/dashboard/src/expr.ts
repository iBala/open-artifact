/**
 * The small expression language of `computed.expr`: arithmetic, comparisons
 * and logic over field names. Hand-written parser, no eval and no
 * new Function, no function calls.
 *
 *   margin_pct = (revenue - cost) / revenue * 100
 *   overdue    = days_open > 30 and status != 'closed'
 *
 * Fields: bare names (letters, digits, _) or quoted with "double quotes" or
 * `backticks` when they hold spaces or dots. Text literals use 'single quotes'.
 * Operators, loosest first: or, and, not, comparisons (= == != <> < <= > >=),
 * + -, * / %, unary minus. true, false and null are literals.
 *
 * Null in, null out: arithmetic with a null gives null, and so does dividing by
 * zero. Comparisons with null are null except = and !=, which test for null.
 * In and/or/not, null counts as false. true and false count as 1 and 0 in
 * arithmetic.
 */

export type Expr =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'null' }
  | { t: 'field'; name: string }
  | { t: 'neg'; arg: Expr }
  | { t: 'not'; arg: Expr }
  | { t: 'bin'; op: BinOp; l: Expr; r: Expr };

type BinOp = '+' | '-' | '*' | '/' | '%' | '=' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';

export class ExprError extends Error {
  constructor(
    message: string,
    readonly at: number,
  ) {
    super(message);
  }
}

interface Token {
  kind: 'num' | 'str' | 'field' | 'word' | 'op' | 'lparen' | 'rparen' | 'end';
  text: string;
  value?: number | string;
  at: number;
}

const MAX_LENGTH = 500;
const MAX_DEPTH = 40;
const WORDS = new Set(['and', 'or', 'not', 'true', 'false', 'null']);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    const start = i;
    if (/[0-9.]/.test(c)) {
      const m = source.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!m) throw new ExprError(`"${c}" is not a number`, i);
      tokens.push({ kind: 'num', text: m[0], value: Number(m[0]), at: start });
      i += m[0].length;
      continue;
    }
    if (c === "'") {
      let text = '';
      i += 1;
      while (i < source.length && source[i] !== "'") {
        if (source[i] === '\\' && i + 1 < source.length) i += 1;
        text += source[i];
        i += 1;
      }
      if (i >= source.length) throw new ExprError('a text literal is missing its closing quote', start);
      i += 1;
      tokens.push({ kind: 'str', text, value: text, at: start });
      continue;
    }
    if (c === '"' || c === '`') {
      const end = source.indexOf(c, i + 1);
      if (end < 0) throw new ExprError(`a quoted field name is missing its closing ${c}`, start);
      const name = source.slice(i + 1, end);
      if (name === '') throw new ExprError('an empty quoted field name', start);
      tokens.push({ kind: 'field', text: name, value: name, at: start });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = source.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/)!;
      const word = m[0];
      i += word.length;
      if (WORDS.has(word.toLowerCase())) tokens.push({ kind: 'word', text: word.toLowerCase(), at: start });
      else tokens.push({ kind: 'field', text: word, value: word, at: start });
      continue;
    }
    if (c === '(') {
      tokens.push({ kind: 'lparen', text: c, at: start });
      i += 1;
      continue;
    }
    if (c === ')') {
      tokens.push({ kind: 'rparen', text: c, at: start });
      i += 1;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (['<=', '>=', '!=', '<>', '==', '&&', '||'].includes(two)) {
      const map: Record<string, string> = { '<>': '!=', '==': '=', '&&': 'and', '||': 'or' };
      tokens.push({ kind: 'op', text: map[two] ?? two, at: start });
      i += 2;
      continue;
    }
    if ('+-*/%<>=!'.includes(c)) {
      tokens.push({ kind: 'op', text: c === '!' ? 'not' : c, at: start });
      i += 1;
      continue;
    }
    if (c === ',') throw new ExprError('"," has no meaning here: expressions have no function calls or lists', i);
    throw new ExprError(`"${c}" is not part of the expression language`, i);
  }
  tokens.push({ kind: 'end', text: '', at: source.length });
  return tokens;
}

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Expr {
    const expr = this.or();
    const next = this.peek();
    if (next.kind !== 'end') throw new ExprError(`unexpected ${describe(next)}`, next.at);
    return expr;
  }

  private peek(): Token {
    return this.tokens[this.pos]!;
  }

  private take(): Token {
    return this.tokens[this.pos++]!;
  }

  private isOp(...ops: string[]): boolean {
    const t = this.peek();
    return (t.kind === 'op' || t.kind === 'word') && ops.includes(t.text);
  }

  private nested<T>(fn: () => T): T {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new ExprError('the expression is nested too deeply', this.peek().at);
    try {
      return fn();
    } finally {
      this.depth -= 1;
    }
  }

  private or(): Expr {
    let l = this.and();
    while (this.isOp('or')) {
      this.take();
      l = { t: 'bin', op: 'or', l, r: this.and() };
    }
    return l;
  }

  private and(): Expr {
    let l = this.not();
    while (this.isOp('and')) {
      this.take();
      l = { t: 'bin', op: 'and', l, r: this.not() };
    }
    return l;
  }

  private not(): Expr {
    if (this.isOp('not')) {
      this.take();
      return this.nested(() => ({ t: 'not', arg: this.not() }));
    }
    return this.compare();
  }

  private compare(): Expr {
    const l = this.add();
    if (this.isOp('=', '!=', '<', '<=', '>', '>=')) {
      const op = this.take().text as BinOp;
      const r = this.add();
      if (this.isOp('=', '!=', '<', '<=', '>', '>=')) {
        throw new ExprError('comparisons cannot be chained; join them with "and"', this.peek().at);
      }
      return { t: 'bin', op, l, r };
    }
    return l;
  }

  private add(): Expr {
    let l = this.mul();
    while (this.isOp('+', '-')) {
      const op = this.take().text as BinOp;
      l = { t: 'bin', op, l, r: this.mul() };
    }
    return l;
  }

  private mul(): Expr {
    let l = this.unary();
    while (this.isOp('*', '/', '%')) {
      const op = this.take().text as BinOp;
      l = { t: 'bin', op, l, r: this.unary() };
    }
    return l;
  }

  private unary(): Expr {
    if (this.isOp('-')) {
      this.take();
      return this.nested(() => ({ t: 'neg', arg: this.unary() }));
    }
    if (this.isOp('+')) {
      this.take();
      return this.unary();
    }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.take();
    switch (t.kind) {
      case 'num':
        return { t: 'num', v: t.value as number };
      case 'str':
        return { t: 'str', v: t.value as string };
      case 'field':
        if (this.peek().kind === 'lparen') {
          throw new ExprError(`"${t.text}(" looks like a function call; expressions have no functions, only + - * / % and comparisons`, t.at);
        }
        return { t: 'field', name: t.value as string };
      case 'word':
        if (t.text === 'true' || t.text === 'false') return { t: 'bool', v: t.text === 'true' };
        if (t.text === 'null') return { t: 'null' };
        break;
      case 'lparen': {
        const inner = this.nested(() => this.or());
        const close = this.take();
        if (close.kind !== 'rparen') throw new ExprError(`expected ")" but found ${describe(close)}`, close.at);
        return inner;
      }
    }
    throw new ExprError(`unexpected ${describe(t)}`, t.at);
  }
}

function describe(t: Token): string {
  return t.kind === 'end' ? 'the end of the expression' : `"${t.text}"`;
}

/** Parses an expression. Throws ExprError, with the character position, when it cannot. */
export function parseExpr(source: string): Expr {
  if (typeof source !== 'string' || source.trim() === '') throw new ExprError('the expression is empty', 0);
  if (source.length > MAX_LENGTH) throw new ExprError(`an expression is at most ${MAX_LENGTH} characters`, MAX_LENGTH);
  return new Parser(tokenize(source)).parse();
}

/** The field names an expression reads, in first-use order. */
export function exprFields(expr: Expr): string[] {
  const out: string[] = [];
  const walk = (e: Expr) => {
    if (e.t === 'field') {
      if (!out.includes(e.name)) out.push(e.name);
    } else if (e.t === 'neg' || e.t === 'not') walk(e.arg);
    else if (e.t === 'bin') {
      walk(e.l);
      walk(e.r);
    }
  };
  walk(expr);
  return out;
}

/** Whether an expression gives a true/false answer rather than a number. */
export function exprIsBoolean(expr: Expr): boolean {
  if (expr.t === 'bool' || expr.t === 'not') return true;
  return expr.t === 'bin' && ['=', '!=', '<', '<=', '>', '>=', 'and', 'or'].includes(expr.op);
}

type Value = number | string | boolean | null;

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function truthy(v: Value): boolean {
  if (v === null) return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v !== '';
  return v;
}

function scalar(v: unknown): Value {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  return null;
}

function compare(a: Value, b: Value): number {
  const na = typeof a === 'number' ? a : null;
  const nb = typeof b === 'number' ? b : null;
  if (na !== null && nb !== null) return na - nb;
  // A number against numeric text compares as numbers.
  const ca = toNumber(a);
  const cb = toNumber(b);
  if ((typeof a === 'number' || typeof b === 'number') && ca !== null && cb !== null) return ca - cb;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Evaluates an expression against one row. Never throws. */
export function evalExpr(expr: Expr, row: Record<string, unknown>): Value {
  switch (expr.t) {
    case 'num':
      return expr.v;
    case 'str':
      return expr.v;
    case 'bool':
      return expr.v;
    case 'null':
      return null;
    case 'field':
      return scalar(row[expr.name]);
    case 'neg': {
      const n = toNumber(evalExpr(expr.arg, row));
      return n === null ? null : -n;
    }
    case 'not':
      return !truthy(evalExpr(expr.arg, row));
    case 'bin': {
      if (expr.op === 'and') return truthy(evalExpr(expr.l, row)) && truthy(evalExpr(expr.r, row));
      if (expr.op === 'or') return truthy(evalExpr(expr.l, row)) || truthy(evalExpr(expr.r, row));
      const l = evalExpr(expr.l, row);
      const r = evalExpr(expr.r, row);
      switch (expr.op) {
        case '=':
          if (l === null || r === null) return l === r;
          return compare(l, r) === 0;
        case '!=':
          if (l === null || r === null) return l !== r;
          return compare(l, r) !== 0;
        case '<':
        case '<=':
        case '>':
        case '>=': {
          if (l === null || r === null) return null;
          const c = compare(l, r);
          return expr.op === '<' ? c < 0 : expr.op === '<=' ? c <= 0 : expr.op === '>' ? c > 0 : c >= 0;
        }
      }
      const a = toNumber(l);
      const b = toNumber(r);
      if (a === null || b === null) return null;
      let out: number;
      switch (expr.op) {
        case '+':
          out = a + b;
          break;
        case '-':
          out = a - b;
          break;
        case '*':
          out = a * b;
          break;
        case '/':
          if (b === 0) return null;
          out = a / b;
          break;
        case '%':
          if (b === 0) return null;
          out = a % b;
          break;
      }
      return Number.isFinite(out) ? out : null;
    }
  }
}
