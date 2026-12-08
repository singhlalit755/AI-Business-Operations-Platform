import { ToolError, type ToolSpec } from '../types.js';

const MAX_EXPRESSION_LENGTH = 500;
const MAX_DEPTH = 60;

const FUNCTIONS: Record<string, { min: number; max: number; apply: (args: number[]) => number }> = {
  sqrt: { min: 1, max: 1, apply: ([x = 0]) => Math.sqrt(x) },
  abs: { min: 1, max: 1, apply: ([x = 0]) => Math.abs(x) },
  floor: { min: 1, max: 1, apply: ([x = 0]) => Math.floor(x) },
  ceil: { min: 1, max: 1, apply: ([x = 0]) => Math.ceil(x) },
  ln: { min: 1, max: 1, apply: ([x = 0]) => Math.log(x) },
  log10: { min: 1, max: 1, apply: ([x = 0]) => Math.log10(x) },
  exp: { min: 1, max: 1, apply: ([x = 0]) => Math.exp(x) },
  round: {
    min: 1,
    max: 2,
    apply: ([x = 0, places = 0]) => {
      const factor = 10 ** Math.trunc(places);
      return Math.round(x * factor) / factor;
    },
  },
  pow: { min: 2, max: 2, apply: ([x = 0, y = 0]) => x ** y },
  min: { min: 1, max: 50, apply: (args) => Math.min(...args) },
  max: { min: 1, max: 50, apply: (args) => Math.max(...args) },
  sum: { min: 1, max: 50, apply: (args) => args.reduce((total, value) => total + value, 0) },
  avg: { min: 1, max: 50, apply: (args) => args.reduce((total, value) => total + value, 0) / args.length },
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

type Token =
  | { kind: 'number'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '^' | '%' | '(' | ')' | ',' };

/**
 * Evaluates arithmetic with a hand-written parser. Model output never reaches
 * eval or Function, so an expression can only ever compute a number.
 */
export function evaluateExpression(expression: string): number {
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new ToolError(`The expression is longer than ${MAX_EXPRESSION_LENGTH} characters.`);
  }
  const tokens = tokenize(expression);
  if (tokens.length === 0) throw new ToolError('The expression is empty.');
  const parser = new Parser(tokens);
  const value = parser.parseExpression(0);
  parser.expectEnd();
  if (!Number.isFinite(value)) {
    throw new ToolError('The result is not a finite number. Check for division by zero or an out-of-range value.');
  }
  // Twelve significant digits hides binary float noise such as 0.1 + 0.2.
  return Number(value.toPrecision(12));
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    const char = input[index] ?? '';
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const number = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(input.slice(index));
    if (number) {
      tokens.push({ kind: 'number', value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(input.slice(index));
    if (name) {
      tokens.push({ kind: 'name', value: name[0].toLowerCase() });
      index += name[0].length;
      continue;
    }
    if (input.startsWith('**', index)) {
      tokens.push({ kind: 'op', value: '^' });
      index += 2;
      continue;
    }
    const mapped = char === '×' ? '*' : char === '÷' ? '/' : char === '−' ? '-' : char;
    if ('+-*/^%(),'.includes(mapped)) {
      tokens.push({ kind: 'op', value: mapped as Extract<Token, { kind: 'op' }>['value'] });
      index += 1;
      continue;
    }
    throw new ToolError(`Unexpected character "${char}" at position ${index + 1}. Write numbers without currency signs or thousands separators.`);
  }
  return tokens;
}

class Parser {
  private position = 0;

  constructor(private readonly tokens: Token[]) {}

  expectEnd(): void {
    const token = this.tokens[this.position];
    if (token) throw new ToolError(`Unexpected "${describe(token)}" after the end of the expression.`);
  }

  parseExpression(depth: number): number {
    if (depth > MAX_DEPTH) throw new ToolError('The expression is nested too deeply.');
    let value = this.parseTerm(depth);
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.takeOp();
      const right = this.parseTerm(depth);
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  private parseTerm(depth: number): number {
    let value = this.parseUnary(depth);
    for (;;) {
      if (this.isOp('*')) {
        this.position += 1;
        value *= this.parseUnary(depth);
      } else if (this.isOp('/')) {
        this.position += 1;
        const divisor = this.parseUnary(depth);
        if (divisor === 0) throw new ToolError('Division by zero.');
        value /= divisor;
      } else if (this.isName('mod')) {
        this.position += 1;
        const divisor = this.parseUnary(depth);
        if (divisor === 0) throw new ToolError('Division by zero.');
        value %= divisor;
      } else {
        return value;
      }
    }
  }

  private parseUnary(depth: number): number {
    if (depth > MAX_DEPTH) throw new ToolError('The expression is nested too deeply.');
    if (this.isOp('-')) {
      this.position += 1;
      return -this.parseUnary(depth + 1);
    }
    if (this.isOp('+')) {
      this.position += 1;
      return this.parseUnary(depth + 1);
    }
    return this.parsePower(depth);
  }

  private parsePower(depth: number): number {
    const base = this.parsePostfix(depth);
    if (this.isOp('^')) {
      this.position += 1;
      return base ** this.parseUnary(depth + 1);
    }
    return base;
  }

  private parsePostfix(depth: number): number {
    let value = this.parsePrimary(depth);
    while (this.isOp('%')) {
      this.position += 1;
      value /= 100;
    }
    return value;
  }

  private parsePrimary(depth: number): number {
    const token = this.tokens[this.position];
    if (!token) throw new ToolError('The expression ends too early.');
    this.position += 1;

    if (token.kind === 'number') return token.value;

    if (token.kind === 'op' && token.value === '(') {
      const value = this.parseExpression(depth + 1);
      this.expectOp(')');
      return value;
    }

    if (token.kind === 'name') {
      if (this.isOp('(')) {
        const fn = Object.hasOwn(FUNCTIONS, token.value) ? FUNCTIONS[token.value] : undefined;
        if (!fn) {
          throw new ToolError(`Unknown function "${token.value}". Available: ${Object.keys(FUNCTIONS).join(', ')}.`);
        }
        this.position += 1;
        const args: number[] = [];
        if (!this.isOp(')')) {
          do {
            args.push(this.parseExpression(depth + 1));
          } while (this.tryOp(','));
        }
        this.expectOp(')');
        if (args.length < fn.min || args.length > fn.max) {
          throw new ToolError(`${token.value}() takes ${fn.min === fn.max ? fn.min : `${fn.min} to ${fn.max}`} arguments.`);
        }
        return fn.apply(args);
      }
      const constant = Object.hasOwn(CONSTANTS, token.value) ? CONSTANTS[token.value] : undefined;
      if (constant === undefined) {
        throw new ToolError(`Unknown name "${token.value}". Use numbers, pi, e, or a function such as round(x, 2).`);
      }
      return constant;
    }

    throw new ToolError(`Unexpected "${describe(token)}".`);
  }

  private isOp(value: string): boolean {
    const token = this.tokens[this.position];
    return token?.kind === 'op' && token.value === value;
  }

  private isName(value: string): boolean {
    const token = this.tokens[this.position];
    return token?.kind === 'name' && token.value === value;
  }

  private takeOp(): string {
    const token = this.tokens[this.position];
    this.position += 1;
    return token?.kind === 'op' ? token.value : '';
  }

  private tryOp(value: string): boolean {
    if (!this.isOp(value)) return false;
    this.position += 1;
    return true;
  }

  private expectOp(value: string): void {
    if (!this.tryOp(value)) throw new ToolError(`Expected "${value}".`);
  }
}

function describe(token: Token): string {
  return String(token.value);
}

export function calculatorTool(): ToolSpec {
  return {
    name: 'calculator',
    scope: 'compute',
    description:
      'Evaluate an arithmetic expression exactly. Use it for any sum, percentage, ratio, or growth rate instead of working the number out yourself. ' +
      'Supports + - * / ^, parentheses, "mod", a postfix % that divides by 100 (so 18% * 42500 is 7650), the constants pi and e, ' +
      `and the functions ${Object.keys(FUNCTIONS).join(', ')}. Write numbers without currency signs or thousands separators.`,
    inputSchema: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_EXPRESSION_LENGTH,
          description: 'The expression, for example "(48200 - 41750) / 41750 * 100".',
        },
      },
      required: ['expression'],
      additionalProperties: false,
    },
    async run(args) {
      const expression = String(args.expression);
      const result = evaluateExpression(expression);
      return {
        content: JSON.stringify({ expression, result }),
        summary: `${expression} = ${result}`,
      };
    },
  };
}
