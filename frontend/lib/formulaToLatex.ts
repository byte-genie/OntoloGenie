// SPDX-License-Identifier: Apache-2.0
import type { CalculationDependency } from '@/types/engines';

export type FormulaLatexOptions = {
	compact?: boolean;
	dependencies?: CalculationDependency[];
};

export type CompiledFormulaLatex = {
	latex: string;
	links: CalculationDependency[];
};

type Token =
	| { type: 'num'; value: string }
	| { type: 'str'; value: string }
	| { type: 'ident'; value: string; quoted?: boolean }
	| { type: 'op'; value: string }
	| { type: 'punct'; value: '(' | ')' | ',' | '[' | ']' };

type ExprNode =
	| { kind: 'num'; value: string }
	| { kind: 'str'; value: string }
	| { kind: 'const'; latex: string; textLen: number }
	| {
			kind: 'ident';
			raw: string;
			qualifiers: string[];
			name: string;
			indexArgs?: ExprNode[];
	  }
	| { kind: 'unary'; op: '-' | 'not'; expr: ExprNode }
	| { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
	| { kind: 'in_list'; expr: ExprNode; values: ExprNode[]; negated?: boolean }
	| { kind: 'between'; expr: ExprNode; low: ExprNode; high: ExprNode }
	| {
			kind: 'call';
			name: string;
			args: ExprNode[];
			distinct?: boolean;
			where?: ExprNode;
			groupBy?: ExprNode[];
	  }
	| {
			kind: 'cases';
			branches: { cond: ExprNode; val: ExprNode }[];
			elseVal?: ExprNode;
	  }
	| { kind: 'implication'; cond: ExprNode; body: ExprNode };

const escapeLatexText = (raw: string): string =>
	raw
		.replace(/\\/g, '\\textbackslash{}')
		.replace(/([#$%&_{}])/g, '\\$1')
		.replace(/~/g, '\\textasciitilde{}')
		.replace(/\^/g, '\\textasciicircum{}');

const escapeMathIdent = (raw: string): string =>
	raw.replace(/([#$%&_{}])/g, '\\$1');

/**
 * Pair straight quotes inside \text{...} into typographic quotes so KaTeX
 * never treats straight apostrophes as math primes.
 */
export const mathQuotes = (math: string): string =>
	math.replace(/\\text\{(?:\\.|[^{}\\])*\}/g, (text) =>
		text.replace(
			/(^|[\s{(=,:])(['"])(.*?)\2(?=$|[\s}),.:;!?])/g,
			(_, prefix: string, quote: string, value: string) =>
				prefix + (quote === "'" ? `‘${value}’` : `“${value}”`),
		),
	);

const tokenize = (input: string): Token[] | null => {
	const tokens: Token[] = [];
	let i = 0;
	const n = input.length;

	while (i < n) {
		const ch = input[i];
		if (/\s/.test(ch)) {
			i += 1;
			continue;
		}

		// Single-quoted string literal
		if (ch === "'") {
			let val = '';
			i += 1;
			let closed = false;
			while (i < n) {
				if (input[i] === "'" && input[i + 1] === "'") {
					val += "'";
					i += 2;
				} else if (input[i] === '\\' && i + 1 < n) {
					val += input[i + 1];
					i += 2;
				} else if (input[i] === "'") {
					i += 1;
					closed = true;
					break;
				} else {
					val += input[i];
					i += 1;
				}
			}
			if (!closed) return null;
			tokens.push({ type: 'str', value: val });
			continue;
		}

		// Double-quoted SQL identifier
		if (ch === '"') {
			let val = '';
			i += 1;
			let closed = false;
			while (i < n) {
				if (input[i] === '"' && input[i + 1] === '"') {
					val += '"';
					i += 2;
				} else if (input[i] === '"') {
					i += 1;
					closed = true;
					break;
				} else {
					val += input[i];
					i += 1;
				}
			}
			if (!closed) return null;
			tokens.push({ type: 'ident', value: val, quoted: true });
			continue;
		}

		// Number literal
		const numMatch = input.slice(i).match(/^\d+(?:\.\d+)?/);
		if (numMatch) {
			tokens.push({ type: 'num', value: numMatch[0] });
			i += numMatch[0].length;
			continue;
		}

		// Multi-character operators
		const two = input.slice(i, i + 2);
		if (two === '<=' || two === '>=' || two === '!=' || two === '<>' || two === '==') {
			tokens.push({ type: 'op', value: two });
			i += 2;
			continue;
		}

		// Punctuation
		if (ch === '(' || ch === ')' || ch === ',' || ch === '[' || ch === ']') {
			tokens.push({ type: 'punct', value: ch });
			i += 1;
			continue;
		}

		// Single-character operators
		if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '=' || ch === '<' || ch === '>') {
			tokens.push({ type: 'op', value: ch });
			i += 1;
			continue;
		}

		// Identifier or dotted identifier chain (a.b.c)
		const identMatch = input
			.slice(i)
			.match(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/);
		if (identMatch) {
			tokens.push({ type: 'ident', value: identMatch[0] });
			i += identMatch[0].length;
			continue;
		}

		// Unrecognized character (e.g. raw LaTeX backslash) -> bail out to fallback
		return null;
	}

	return tokens;
};

class Parser {
	private pos = 0;
	constructor(private readonly tokens: Token[]) {}

	peek(offset = 0): Token | undefined {
		return this.tokens[this.pos + offset];
	}

	next(): Token | undefined {
		const tok = this.tokens[this.pos];
		this.pos += 1;
		return tok;
	}

	isEnd(): boolean {
		return this.pos >= this.tokens.length;
	}

	matchKeyword(kw: string, offset = 0): boolean {
		const tok = this.peek(offset);
		return (
			tok?.type === 'ident' &&
			!tok.quoted &&
			tok.value.toUpperCase() === kw.toUpperCase()
		);
	}

	consumeKeyword(kw: string): boolean {
		if (this.matchKeyword(kw)) {
			this.next();
			return true;
		}
		return false;
	}

	matchPunct(p: '(' | ')' | ',' | '[' | ']'): boolean {
		const tok = this.peek();
		return tok?.type === 'punct' && tok.value === p;
	}

	consumePunct(p: '(' | ')' | ',' | '[' | ']'): boolean {
		if (this.matchPunct(p)) {
			this.next();
			return true;
		}
		return false;
	}

	parseRoot(): ExprNode | null {
		if (this.isEnd()) return null;
		const expr = this.parseImplication();
		if (!expr || !this.isEnd()) return null;
		return expr;
	}

	private parseImplication(): ExprNode | null {
		// Statement-style: IF <cond> THEN <thenExpr> [ELSE <elseExpr>]
		if (this.matchKeyword('IF') && this.peek(1)?.value !== '(') {
			this.next();
			const cond = this.parseOr();
			if (!cond || !this.consumeKeyword('THEN')) return null;
			const thenExpr = this.parseImplication();
			if (!thenExpr) return null;
			if (this.consumeKeyword('ELSE')) {
				const elseExpr = this.parseImplication();
				if (!elseExpr) return null;
				return buildCases([{ cond, val: thenExpr }], elseExpr);
			}
			return { kind: 'implication', cond, body: thenExpr };
		}
		return this.parseOr();
	}

	private parseOr(): ExprNode | null {
		let left = this.parseAnd();
		if (!left) return null;
		while (this.consumeKeyword('OR')) {
			const right = this.parseAnd();
			if (!right) return null;
			left = { kind: 'binary', op: 'or', left, right };
		}
		return left;
	}

	private parseAnd(): ExprNode | null {
		let left = this.parseNot();
		if (!left) return null;
		while (this.consumeKeyword('AND')) {
			const right = this.parseNot();
			if (!right) return null;
			left = { kind: 'binary', op: 'and', left, right };
		}
		return left;
	}

	private parseNot(): ExprNode | null {
		if (this.matchKeyword('NOT') && this.peek(1)?.value !== '(') {
			this.next();
			const operand = this.parseNot();
			if (!operand) return null;
			return { kind: 'unary', op: 'not', expr: operand };
		}
		return this.parseComparison();
	}

	private parseComparison(): ExprNode | null {
		const left = this.parseAdditive();
		if (!left) return null;

		// IS [NOT] NULL
		if (this.consumeKeyword('IS')) {
			const neg = this.consumeKeyword('NOT');
			if (!this.consumeKeyword('NULL')) return null;
			return {
				kind: 'binary',
				op: neg ? '!=' : '=',
				left,
				right: { kind: 'const', latex: '\\mathrm{NULL}', textLen: 4 },
			};
		}

		// [NOT] IN (...)
		const negPrefix = this.matchKeyword('NOT') && (this.matchKeyword('IN', 1) || this.matchKeyword('BETWEEN', 1));
		if (negPrefix) this.next();

		if (this.consumeKeyword('IN')) {
			if (!this.consumePunct('(')) return null;
			const values: ExprNode[] = [];
			if (!this.matchPunct(')')) {
				while (true) {
					const item = this.parseOr();
					if (!item) return null;
					values.push(item);
					if (!this.consumePunct(',')) break;
				}
			}
			if (!this.consumePunct(')') || values.length === 0) return null;
			return { kind: 'in_list', expr: left, values, negated: negPrefix };
		}

		if (this.consumeKeyword('BETWEEN')) {
			const low = this.parseAdditive();
			if (!low || !this.consumeKeyword('AND')) return null;
			const high = this.parseAdditive();
			if (!high) return null;
			const node: ExprNode = { kind: 'between', expr: left, low, high };
			return negPrefix ? { kind: 'unary', op: 'not', expr: node } : node;
		}

		const tok = this.peek();
		if (
			tok?.type === 'op' &&
			['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(tok.value)
		) {
			this.next();
			const right = this.parseAdditive();
			if (!right) return null;
			const normOp = tok.value === '==' ? '=' : tok.value === '<>' ? '!=' : tok.value;
			return { kind: 'binary', op: normOp, left, right };
		}

		return left;
	}

	private parseAdditive(): ExprNode | null {
		let left = this.parseMultiplicative();
		if (!left) return null;
		while (true) {
			const tok = this.peek();
			if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
				this.next();
				const right = this.parseMultiplicative();
				if (!right) return null;
				left = { kind: 'binary', op: tok.value, left, right };
			} else {
				break;
			}
		}
		return left;
	}

	private parseMultiplicative(): ExprNode | null {
		let left = this.parseUnary();
		if (!left) return null;
		while (true) {
			const tok = this.peek();
			if (tok?.type === 'op' && (tok.value === '*' || tok.value === '/')) {
				this.next();
				const right = this.parseUnary();
				if (!right) return null;
				left = { kind: 'binary', op: tok.value, left, right };
			} else {
				break;
			}
		}
		return left;
	}

	private parseUnary(): ExprNode | null {
		const tok = this.peek();
		if (tok?.type === 'op' && (tok.value === '-' || tok.value === '+')) {
			this.next();
			const operand = this.parseUnary();
			if (!operand) return null;
			return tok.value === '-' ? { kind: 'unary', op: '-', expr: operand } : operand;
		}
		return this.parsePrimary();
	}

	private parseCaseExpr(): ExprNode | null {
		// CASE [subject] WHEN c1 THEN v1 ... [ELSE e] END
		this.next(); // consume CASE
		let subject: ExprNode | null = null;
		if (!this.matchKeyword('WHEN')) {
			subject = this.parseOr();
			if (!subject) return null;
		}
		const branches: { cond: ExprNode; val: ExprNode }[] = [];
		while (this.consumeKeyword('WHEN')) {
			const rawCond = this.parseOr();
			if (!rawCond || !this.consumeKeyword('THEN')) return null;
			const val = this.parseOr();
			if (!val) return null;
			const cond: ExprNode = subject
				? { kind: 'binary', op: '=', left: subject, right: rawCond }
				: rawCond;
			branches.push({ cond, val });
		}
		if (branches.length === 0) return null;
		let elseVal: ExprNode | undefined;
		if (this.consumeKeyword('ELSE')) {
			const parsedElse = this.parseOr();
			if (!parsedElse) return null;
			elseVal = parsedElse;
		}
		if (!this.consumeKeyword('END')) return null;
		return buildCases(branches, elseVal);
	}

	private parsePrimary(): ExprNode | null {
		if (this.matchKeyword('CASE')) {
			return this.parseCaseExpr();
		}

		if (this.consumePunct('(')) {
			const inner = this.parseImplication();
			if (!inner || !this.consumePunct(')')) return null;
			return inner;
		}

		const tok = this.peek();
		if (!tok) return null;

		if (tok.type === 'num') {
			this.next();
			return { kind: 'num', value: tok.value };
		}

		if (tok.type === 'str') {
			this.next();
			return { kind: 'str', value: tok.value };
		}

		if (tok.type === 'ident') {
			this.next();
			const upper = tok.value.toUpperCase();
			if (!tok.quoted && (upper === 'TRUE' || upper === 'FALSE' || upper === 'NULL')) {
				const label = upper === 'NULL' ? '\\mathrm{NULL}' : `\\text{${tok.value.toLowerCase()}}`;
				return { kind: 'const', latex: label, textLen: tok.value.length };
			}

			// Function call: IDENT(...)
			if (this.consumePunct('(')) {
				let distinct = false;
				const args: ExprNode[] = [];
				if (this.peek()?.type === 'op' && this.peek()?.value === '*' && this.peek(1)?.value === ')') {
					this.next(); // *
					args.push({ kind: 'const', latex: '*', textLen: 1 });
				} else if (!this.matchPunct(')')) {
					if (this.consumeKeyword('DISTINCT')) {
						distinct = true;
					}
					while (true) {
						// Support LOOKUP(table.col, key = val) or standard args
						const arg = this.parseImplication();
						if (!arg) return null;
						args.push(arg);
						if (!this.consumePunct(',')) break;
					}
				}
				if (!this.consumePunct(')')) return null;

				// IF(cond, thenVal, elseVal) -> piecewise cases
				if ((upper === 'IF' || upper === 'IIF') && (args.length === 2 || args.length === 3)) {
					return buildCases([{ cond: args[0], val: args[1] }], args[2]);
				}

				if (upper === 'NOT' && args.length === 1) {
					return { kind: 'unary', op: 'not', expr: args[0] };
				}

				let whereExpr: ExprNode | undefined;
				if (this.consumeKeyword('WHERE')) {
					const w = this.parseOr();
					if (!w) return null;
					whereExpr = w;
				}
				let groupBy: ExprNode[] | undefined;
				if (this.consumeKeyword('BY')) {
					groupBy = [];
					while (true) {
						const g = this.parsePrimary();
						if (!g) return null;
						groupBy.push(g);
						if (!this.consumePunct(',')) break;
					}
				}

				return {
					kind: 'call',
					name: tok.value,
					args,
					distinct,
					where: whereExpr,
					groupBy,
				};
			}

			const parts = tok.quoted ? [tok.value] : tok.value.split('.');
			const colName = parts[parts.length - 1];
			const qualifiers = parts.slice(0, -1);

			let indexArgs: ExprNode[] | undefined;
			if (this.consumePunct('[')) {
				indexArgs = [];
				if (!this.matchPunct(']')) {
					while (true) {
						const idxExpr = this.parseOr();
						if (!idxExpr) return null;
						indexArgs.push(idxExpr);
						if (!this.consumePunct(',')) break;
					}
				}
				if (!this.consumePunct(']')) return null;
			}

			return {
				kind: 'ident',
				raw: tok.value,
				qualifiers,
				name: colName,
				indexArgs,
			};
		}

		return null;
	}
}

const buildCases = (
	branches: { cond: ExprNode; val: ExprNode }[],
	elseVal?: ExprNode,
): ExprNode => {
	const flat = [...branches];
	let curElse = elseVal;
	while (curElse && curElse.kind === 'cases') {
		flat.push(...curElse.branches);
		curElse = curElse.elseVal;
	}
	return { kind: 'cases', branches: flat, elseVal: curElse };
};

const flattenBinary = (node: ExprNode, op: string): ExprNode[] => {
	if (node.kind === 'binary' && node.op === op) {
		return [...flattenBinary(node.left, op), ...flattenBinary(node.right, op)];
	}
	return [node];
};

const isSimpleLiteral = (node: ExprNode): boolean =>
	node.kind === 'str' || node.kind === 'num' || node.kind === 'const';

/**
 * Normalize AST: collapse `col = 'A' or col = 'B'` into `col ∈ {'A', 'B'}`
 * and `col != 'A' and col != 'B'` into `col ∉ {'A', 'B'}`.
 */
const normalizeAst = (node: ExprNode): ExprNode => {
	switch (node.kind) {
		case 'unary':
			return { ...node, expr: normalizeAst(node.expr) };
		case 'in_list':
			return {
				...node,
				expr: normalizeAst(node.expr),
				values: node.values.map(normalizeAst),
			};
		case 'between':
			return {
				expr: normalizeAst(node.expr),
				low: normalizeAst(node.low),
				high: normalizeAst(node.high),
				kind: 'between',
			};
		case 'call':
			return {
				...node,
				args: node.args.map(normalizeAst),
				where: node.where ? normalizeAst(node.where) : undefined,
				groupBy: node.groupBy?.map(normalizeAst),
			};
		case 'cases':
			return {
				kind: 'cases',
				branches: node.branches.map((b) => ({
					cond: normalizeAst(b.cond),
					val: normalizeAst(b.val),
				})),
				elseVal: node.elseVal ? normalizeAst(node.elseVal) : undefined,
			};
		case 'implication':
			return {
				kind: 'implication',
				cond: normalizeAst(node.cond),
				body: normalizeAst(node.body),
			};
		case 'binary': {
			if (node.op === 'or' || node.op === 'and') {
				const targetCmp = node.op === 'or' ? '=' : '!=';
				const terms = flattenBinary(node, node.op).map(normalizeAst);
				const grouped = new Map<
					string,
					{ firstIdx: number; ident: ExprNode; vals: ExprNode[]; indices: Set<number> }
				>();
				terms.forEach((term, idx) => {
					if (
						term.kind === 'binary' &&
						term.op === targetCmp &&
						term.left.kind === 'ident' &&
						isSimpleLiteral(term.right)
					) {
						const key = term.left.raw;
						const entry = grouped.get(key);
						if (entry) {
							entry.vals.push(term.right);
							entry.indices.add(idx);
						} else {
							grouped.set(key, {
								firstIdx: idx,
								ident: term.left,
								vals: [term.right],
								indices: new Set([idx]),
							});
						}
					}
				});

				const collapsedTerms: ExprNode[] = [];
				terms.forEach((term, idx) => {
					let handled = false;
					for (const entry of grouped.values()) {
						if (entry.vals.length >= 2 && entry.indices.has(idx)) {
							handled = true;
							if (entry.firstIdx === idx) {
								collapsedTerms.push({
									kind: 'in_list',
									expr: entry.ident,
									values: entry.vals,
									negated: node.op === 'and',
								});
							}
							break;
						}
					}
					if (!handled) collapsedTerms.push(term);
				});

				return collapsedTerms
					.slice(1)
					.reduce<ExprNode>(
						(acc, right) => ({ kind: 'binary', op: node.op, left: acc, right }),
						collapsedTerms[0],
					);
			}
			return {
				kind: 'binary',
				op: node.op,
				left: normalizeAst(node.left),
				right: normalizeAst(node.right),
			};
		}
		default:
			return node;
	}
};

const collectAmbiguousLowerNames = (root: ExprNode): Set<string> => {
	const sourcesByCol = new Map<string, Set<string>>();
	const visit = (n: ExprNode) => {
		switch (n.kind) {
			case 'ident': {
				const key = n.name.toLowerCase();
				const qualKey = n.qualifiers.join('.').toLowerCase();
				if (qualKey) {
					const set = sourcesByCol.get(key) ?? new Set<string>();
					set.add(qualKey);
					sourcesByCol.set(key, set);
				}
				n.indexArgs?.forEach(visit);
				break;
			}
			case 'unary':
				visit(n.expr);
				break;
			case 'binary':
				visit(n.left);
				visit(n.right);
				break;
			case 'in_list':
				visit(n.expr);
				n.values.forEach(visit);
				break;
			case 'between':
				visit(n.expr);
				visit(n.low);
				visit(n.high);
				break;
			case 'call':
				n.args.forEach(visit);
				if (n.where) visit(n.where);
				n.groupBy?.forEach(visit);
				break;
			case 'cases':
				n.branches.forEach((b) => {
					visit(b.cond);
					visit(b.val);
				});
				if (n.elseVal) visit(n.elseVal);
				break;
			case 'implication':
				visit(n.cond);
				visit(n.body);
				break;
			default:
				break;
		}
	};
	visit(root);
	const ambiguous = new Set<string>();
	for (const [col, sources] of sourcesByCol.entries()) {
		if (sources.size > 1) ambiguous.add(col);
	}
	return ambiguous;
};

const containsTallConstruct = (n: ExprNode, compact: boolean): boolean => {
	if (compact) return false;
	switch (n.kind) {
		case 'cases':
			return true;
		case 'binary':
			return (
				n.op === '/' ||
				containsTallConstruct(n.left, compact) ||
				containsTallConstruct(n.right, compact)
			);
		case 'unary':
			return containsTallConstruct(n.expr, compact);
		case 'call':
			return n.args.some((a) => containsTallConstruct(a, compact));
		default:
			return false;
	}
};

const estimatePlainLength = (n: ExprNode, ambiguous: Set<string>): number => {
	switch (n.kind) {
		case 'num':
			return n.value.length;
		case 'str':
			return n.value.length + 2;
		case 'const':
			return n.textLen;
		case 'ident': {
			const keepQual =
				ambiguous.has(n.name.toLowerCase()) && n.qualifiers.length > 0
					? `${n.qualifiers[n.qualifiers.length - 1]}.`
					: '';
			return keepQual.length + n.name.length;
		}
		case 'unary':
			return 2 + estimatePlainLength(n.expr, ambiguous);
		case 'binary':
			return (
				estimatePlainLength(n.left, ambiguous) +
				3 +
				estimatePlainLength(n.right, ambiguous)
			);
		case 'in_list':
			return (
				estimatePlainLength(n.expr, ambiguous) +
				5 +
				n.values.reduce((acc, v) => acc + estimatePlainLength(v, ambiguous) + 2, 0)
			);
		case 'between':
			return (
				estimatePlainLength(n.low, ambiguous) +
				estimatePlainLength(n.expr, ambiguous) +
				estimatePlainLength(n.high, ambiguous) +
				6
			);
		case 'call':
			return (
				n.name.length +
				2 +
				n.args.reduce((acc, a) => acc + estimatePlainLength(a, ambiguous) + 2, 0) +
				(n.where ? 7 + estimatePlainLength(n.where, ambiguous) : 0)
			);
		case 'cases':
			return n.branches.reduce(
				(acc, b) =>
					acc +
					estimatePlainLength(b.cond, ambiguous) +
					estimatePlainLength(b.val, ambiguous) +
					8,
				n.elseVal ? estimatePlainLength(n.elseVal, ambiguous) + 10 : 0,
			);
		case 'implication':
			return (
				estimatePlainLength(n.cond, ambiguous) +
				4 +
				estimatePlainLength(n.body, ambiguous)
			);
	}
};

const getPrecedence = (n: ExprNode, compact: boolean): number => {
	switch (n.kind) {
		case 'implication':
			return 0;
		case 'binary':
			if (n.op === 'or') return 1;
			if (n.op === 'and') return 2;
			if (['=', '!=', '<', '<=', '>', '>='].includes(n.op)) return 3;
			if (n.op === '+' || n.op === '-') return 4;
			if (n.op === '*') return 5;
			if (n.op === '/') return compact ? 5 : 7; // \frac visually groups numerator/denominator
			return 3;
		case 'in_list':
		case 'between':
			return 3;
		case 'unary':
			return 6;
		default:
			return 7;
	}
};

const matchDependency = (
	qualifiers: string[],
	colName: string,
	dependencies: CalculationDependency[],
): CalculationDependency | null => {
	if (dependencies.length === 0) return null;
	const exact = dependencies.filter(
		(d) => d.name === colName || d.name.split('.').pop() === colName,
	);
	const candidates =
		exact.length > 0
			? exact
			: dependencies.filter(
					(d) =>
						d.name.toLowerCase() === colName.toLowerCase() ||
						d.name.split('.').pop()?.toLowerCase() === colName.toLowerCase(),
				);
	if (candidates.length === 1) return candidates[0];
	if (candidates.length > 1 && qualifiers.length > 0) {
		const qualTokens = qualifiers.flatMap((q) => q.toLowerCase().split('_')).filter(Boolean);
		const scored = candidates
			.map((dep) => {
				const entLow = dep.entity.toLowerCase();
				let score = 0;
				for (const q of qualifiers) {
					const ql = q.toLowerCase();
					if (entLow === ql || ql.includes(entLow) || entLow.includes(ql)) {
						score += 10;
					}
				}
				for (const qt of qualTokens) {
					if (qt.length > 2 && entLow.includes(qt)) score += 3;
				}
				return { dep, score };
			})
			.sort((a, b) => b.score - a.score);
		if (scored[0].score > (scored[1]?.score ?? 0)) {
			return scored[0].dep;
		}
	}
	return null;
};

const OP_LATEX: Record<string, string> = {
	or: '\\lor',
	and: '\\land',
	'=': '=',
	'!=': '\\ne',
	'<': '<',
	'<=': '\\le',
	'>': '>',
	'>=': '\\ge',
	'+': '+',
	'-': '-',
	'*': '\\cdot',
	'/': '/',
};

const flattenAdditiveTerms = (
	node: ExprNode,
): { sign: '' | '+' | '-'; expr: ExprNode }[] => {
	if (node.kind === 'binary' && (node.op === '+' || node.op === '-')) {
		const leftItems = flattenAdditiveTerms(node.left);
		return [...leftItems, { sign: node.op, expr: node.right }];
	}
	return [{ sign: '', expr: node }];
};

const emitLatex = (
	root: ExprNode,
	options: { compact: boolean; dependencies: CalculationDependency[] },
): CompiledFormulaLatex => {
	const { compact, dependencies } = options;
	const ambiguous = collectAmbiguousLowerNames(root);
	const links: CalculationDependency[] = [];

	const wrapParen = (tex: string, inner: ExprNode): string =>
		containsTallConstruct(inner, compact) ? `\\left(${tex}\\right)` : `(${tex})`;

	const renderChild = (
		child: ExprNode,
		parentPrec: number,
		opts?: { rightOfSubOrDiv?: boolean },
	): string => {
		const childPrec = getPrecedence(child, compact);
		const tex = render(child, false);
		if (childPrec < parentPrec) return wrapParen(tex, child);
		if (opts?.rightOfSubOrDiv && childPrec === parentPrec && child.kind === 'binary') {
			return wrapParen(tex, child);
		}
		return tex;
	};

	const render = (node: ExprNode, isTopLevel: boolean): string => {
		switch (node.kind) {
			case 'num':
				return node.value;
			case 'str':
				return `\\text{‘${escapeLatexText(node.value)}’}`;
			case 'const':
				return node.latex;
			case 'ident': {
				const keepQual =
					ambiguous.has(node.name.toLowerCase()) && node.qualifiers.length > 0
						? `${node.qualifiers[node.qualifiers.length - 1]}.`
						: '';
				const displayLabel = `${keepQual}${node.name}`;
				let tex = `\\mathrm{${escapeMathIdent(displayLabel)}}`;
				const dep = matchDependency(node.qualifiers, node.name, dependencies);
				if (dep && !compact) {
					const refIdx = links.push(dep) - 1;
					tex = `\\href{#math-ref-${refIdx}}{${tex}}`;
				}
				if (node.indexArgs && node.indexArgs.length > 0) {
					const idxTex = node.indexArgs.map((a) => render(a, false)).join(', ');
					tex += `\\left[${idxTex}\\right]`;
				}
				return tex;
			}
			case 'unary': {
				const inner = renderChild(node.expr, 6);
				return node.op === 'not' ? `\\neg ${inner}` : `-${inner}`;
			}
			case 'in_list': {
				const lhs = renderChild(node.expr, 3);
				const op = node.negated ? '\\notin' : '\\in';
				const items = node.values.map((v) => render(v, false)).join(',\\, ');
				return `${lhs} ${op} \\left\\{${items}\\right\\}`;
			}
			case 'between': {
				const low = renderChild(node.low, 3);
				const mid = renderChild(node.expr, 3);
				const high = renderChild(node.high, 3);
				return `${low} \\le ${mid} \\le ${high}`;
			}
			case 'call': {
				const fnTex = `\\operatorname{${escapeMathIdent(node.name.toUpperCase())}}`;
				const argPrefix = node.distinct ? '\\mathrm{DISTINCT}\\; ' : '';
				const argsTex = node.args.map((a) => render(a, false)).join(', ');
				const hasTall = node.args.some((a) => containsTallConstruct(a, compact));
				const callCore = hasTall
					? `${fnTex}\\!\\left(${argPrefix}${argsTex}\\right)`
					: `${fnTex}(${argPrefix}${argsTex})`;
				let suffix = '';
				if (node.where) {
					suffix += ` \\;\\text{where}\\; ${render(node.where, false)}`;
				}
				if (node.groupBy && node.groupBy.length > 0) {
					suffix += ` \\;\\text{by}\\; ${node.groupBy.map((g) => render(g, false)).join(', ')}`;
				}
				return callCore + suffix;
			}
			case 'cases': {
				if (compact) {
					const first = node.branches[0];
					const v1 = render(first.val, false);
					const c1 = render(first.cond, false);
					if (node.branches.length === 1 && node.elseVal) {
						return `${v1} \\;\\text{if}\\; ${c1} \\;\\text{else}\\; ${render(node.elseVal, false)}`;
					}
					return `${v1} \\;\\text{if}\\; ${c1},\\; \\dots`;
				}
				const rows = node.branches.map(
					(b) => `${render(b.val, false)}, & \\text{if } ${render(b.cond, false)}`,
				);
				if (node.elseVal) {
					rows.push(`${render(node.elseVal, false)}, & \\text{otherwise}`);
				}
				return `\\begin{cases}\n${rows.join(' \\\\\n')}\n\\end{cases}`;
			}
			case 'implication': {
				const cTex = render(node.cond, false);
				const bTex = render(node.body, false);
				if (!compact && isTopLevel && estimatePlainLength(node, ambiguous) > 52) {
					return `\\begin{aligned}\n&\\text{if } ${cTex} \\\\\n&\\implies\\; ${bTex}\n\\end{aligned}`;
				}
				return `${cTex} \\implies ${bTex}`;
			}
			case 'binary': {
				// Multi-line aligned boolean chains at top level in full mode
				if (!compact && isTopLevel && (node.op === 'or' || node.op === 'and')) {
					const chain = flattenBinary(node, node.op);
					const totalLen = estimatePlainLength(node, ambiguous);
					if (chain.length >= 2 && (totalLen > 46 || chain.length >= 3)) {
						const prec = getPrecedence(node, compact);
						const opSym = OP_LATEX[node.op];
						const lines = chain.map((term, idx) => {
							const tTex = renderChild(term, prec);
							return idx === 0 ? `&${tTex}` : `${opSym}\\; &${tTex}`;
						});
						return `\\begin{aligned}\n${lines.join(' \\\\\n')}\n\\end{aligned}`;
					}
				}

				// Multi-line aligned wide additive chains (e.g. multi-system SUM + SUM)
				if (!compact && isTopLevel && (node.op === '+' || node.op === '-')) {
					const terms = flattenAdditiveTerms(node);
					const totalLen = estimatePlainLength(node, ambiguous);
					if (terms.length >= 2 && totalLen > 70) {
						const lines = terms.map((item, idx) => {
							const tTex = renderChild(item.expr, 4, {
								rightOfSubOrDiv: item.sign === '-',
							});
							return idx === 0 ? `&${tTex}` : `${item.sign}\\; &${tTex}`;
						});
						return `\\begin{aligned}\n${lines.join(' \\\\\n')}\n\\end{aligned}`;
					}
				}

				if (node.op === '/' && !compact) {
					const num = render(node.left, false);
					const den = render(node.right, false);
					return `\\frac{${num}}{${den}}`;
				}

				const prec = getPrecedence(node, compact);
				const lhs = renderChild(node.left, prec);
				const rhs = renderChild(node.right, prec, {
					rightOfSubOrDiv: node.op === '-' || (compact && node.op === '/'),
				});
				const opTex = OP_LATEX[node.op] ?? node.op;
				return `${lhs} ${opTex} ${rhs}`;
			}
		}
	};

	return {
		latex: render(root, true),
		links,
	};
};

/**
 * Fallback link injector when only raw LaTeX is supplied (mirrors task-genie's linkMath).
 */
const linkRawLatex = (
	rawLatex: string,
	dependencies: CalculationDependency[],
	compact: boolean,
): CompiledFormulaLatex => {
	const cleaned = mathQuotes(rawLatex);
	if (compact || dependencies.length === 0 || /\\(?:href|url|def|newcommand)/.test(cleaned)) {
		return { latex: cleaned, links: [] };
	}
	const links: CalculationDependency[] = [];
	const tokenRe =
		/\\(mathrm|text|mathit|mathbf|operatorname|begin|end)\{((?:\\.|[^{}\\])*)\}|\\[a-zA-Z]+|\\.|[a-zA-Z][a-zA-Z0-9]*(?:(?:\\_|[._])[a-zA-Z0-9]+)*/g;
	const latex = cleaned.replace(tokenRe, (full, cmd?: string, content?: string) => {
		if (cmd && !['mathrm', 'mathit', 'mathbf'].includes(cmd)) return full;
		if (!cmd && full.startsWith('\\')) return full;
		const ident = (content ?? full).replace(/\\([_#$%&])/g, '$1');
		const parts = ident.split('.');
		const col = parts[parts.length - 1];
		const dep = matchDependency(parts.slice(0, -1), col, dependencies);
		if (!dep) return full;
		const idx = links.push(dep) - 1;
		return `\\href{#math-ref-${idx}}{${full}}`;
	});
	return { latex, links };
};

/**
 * Parse a semantic formula string into clean, precedence-aware KaTeX with
 * piecewise `\begin{cases}`, `\begin{aligned}` boolean/additive wrapping,
 * and occurrence-ordered `\href{#math-ref-N}` dependency links.
 */
export const compileFormulaForKatex = (
	formula: string,
	rawLatex?: string | null,
	options: FormulaLatexOptions = {},
): CompiledFormulaLatex => {
	const compact = Boolean(options.compact);
	const dependencies = options.dependencies ?? [];
	const trimmedFormula = (formula ?? '').trim();

	if (trimmedFormula) {
		const tokens = tokenize(trimmedFormula);
		if (tokens && tokens.length > 0) {
			const parsed = new Parser(tokens).parseRoot();
			if (parsed) {
				const normalized = normalizeAst(parsed);
				return emitLatex(normalized, { compact, dependencies });
			}
		}
	}

	const fallback = (rawLatex && rawLatex.trim()) || trimmedFormula;
	if (!fallback) return { latex: '', links: [] };
	return linkRawLatex(fallback, dependencies, compact);
};

export const formulaToLatex = (
	formula: string,
	options?: { compact?: boolean },
): string => compileFormulaForKatex(formula, null, options).latex;
