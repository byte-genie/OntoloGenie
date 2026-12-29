// SPDX-License-Identifier: Apache-2.0
'use client';

import { createElement, type ReactNode } from 'react';
import type { CalculationDependency } from '@/types/engines';

export type FormulaBlockProps = {
	formula: string;
	latex?: string | null;
	dependencies?: CalculationDependency[];
	onSelectDependency?: (dep: CalculationDependency) => void;
	compact?: boolean;
};

type MathNode =
	| { kind: 'frac'; num: MathNode[]; den: MathNode[] }
	| { kind: 'ident'; name: string; isFunc?: boolean }
	| { kind: 'num'; value: string }
	| { kind: 'op'; symbol: string };

const OP_SYMBOLS: Record<string, string> = {
	'\\le': '≤',
	'\\ge': '≥',
	'\\ne': '≠',
	'\\cdot': '·',
	'\\sum': '∑',
	'<=': '≤',
	'>=': '≥',
	'!=': '≠',
	'==': '=',
	'*': '·',
};

const readBalancedBraces = (src: string, startIdx: number): [string, number] | null => {
	if (src[startIdx] !== '{') return null;
	let depth = 0;
	for (let i = startIdx; i < src.length; i += 1) {
		if (src[i] === '{') depth += 1;
		else if (src[i] === '}') {
			depth -= 1;
			if (depth === 0) return [src.slice(startIdx + 1, i), i + 1];
		}
	}
	return null;
};

const parseTexNodes = (src: string): MathNode[] => {
	const out: MathNode[] = [];
	let i = 0;
	while (i < src.length) {
		const ch = src[i];
		if (/\s/.test(ch)) {
			i += 1;
			continue;
		}
		if (src.startsWith('\\frac', i)) {
			let cur = i + 5;
			while (cur < src.length && /\s/.test(src[cur])) cur += 1;
			const first = readBalancedBraces(src, cur);
			if (first) {
				cur = first[1];
				while (cur < src.length && /\s/.test(src[cur])) cur += 1;
				const second = readBalancedBraces(src, cur);
				if (second) {
					out.push({
						kind: 'frac',
						num: parseTexNodes(first[0]),
						den: parseTexNodes(second[0]),
					});
					i = second[1];
					continue;
				}
			}
		}
		if (src.startsWith('\\mathrm', i) || src.startsWith('\\operatorname', i)) {
			const isFunc = src.startsWith('\\operatorname', i);
			let cur = i + (isFunc ? 13 : 7);
			while (cur < src.length && /\s/.test(src[cur])) cur += 1;
			const content = readBalancedBraces(src, cur);
			if (content) {
				out.push({
					kind: 'ident',
					name: content[0].replace(/\\_/g, '_'),
					isFunc,
				});
				i = content[1];
				continue;
			}
		}
		const cmdMatch = src.slice(i).match(/^(\\[A-Za-z]+)/);
		if (cmdMatch) {
			const cmd = cmdMatch[1];
			out.push({ kind: 'op', symbol: OP_SYMBOLS[cmd] ?? cmd.slice(1) });
			i += cmd.length;
			continue;
		}
		const twoChar = src.slice(i, i + 2);
		if (twoChar in OP_SYMBOLS) {
			out.push({ kind: 'op', symbol: OP_SYMBOLS[twoChar] });
			i += 2;
			continue;
		}
		const numMatch = src.slice(i).match(/^\d+(?:\.\d+)?/);
		if (numMatch) {
			out.push({ kind: 'num', value: numMatch[0] });
			i += numMatch[0].length;
			continue;
		}
		const identMatch = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_.]*/);
		if (identMatch) {
			const raw = identMatch[0];
			const nextCh = src.slice(i + raw.length).trimStart()[0];
			out.push({ kind: 'ident', name: raw, isFunc: nextCh === '(' });
			i += raw.length;
			continue;
		}
		if (ch === '\\' && src[i + 1] === '_') {
			out.push({ kind: 'op', symbol: '_' });
			i += 2;
			continue;
		}
		out.push({ kind: 'op', symbol: OP_SYMBOLS[ch] ?? ch });
		i += 1;
	}
	return out;
};

const mEl = (tag: string, props: Record<string, unknown> | null, ...children: ReactNode[]) =>
	createElement(tag, props, ...children);

/**
 * Typesets semantic model formulas and constraints via native MathML,
 * turning unambiguous column/metric references into interactive buttons.
 */
export const FormulaBlock = ({
	formula,
	latex,
	dependencies = [],
	onSelectDependency,
	compact = false,
}: FormulaBlockProps) => {
	const raw = (latex && latex.trim()) || formula.trim();
	if (!raw) {
		return <span className="text-xs text-secondary">—</span>;
	}

	const nodes = parseTexNodes(raw);
	if (nodes.length === 0) {
		if (compact) {
			return (
				<span className="block truncate font-mono text-[10.5px] text-body">
					{formula || raw}
				</span>
			);
		}
		return (
			<code className="block overflow-x-auto rounded bg-surface-system px-3 py-2 font-mono text-xs text-heading">
				{formula || raw}
			</code>
		);
	}

	const renderList = (items: MathNode[], keyPrefix: string): ReactNode[] =>
		items.map((node, idx) => {
			const key = `${keyPrefix}-${idx}`;
			if (node.kind === 'frac') {
				return mEl(
					'mfrac',
					{ key },
					mEl('mrow', null, ...renderList(node.num, `${key}-n`)),
					mEl('mrow', null, ...renderList(node.den, `${key}-d`)),
				);
			}
			if (node.kind === 'num') {
				return mEl('mn', { key }, node.value);
			}
			if (node.kind === 'op') {
				return mEl('mo', { key }, node.symbol);
			}
			const shortName = node.name.split('.').pop() ?? node.name;
			const matchingDeps = dependencies.filter(
				(d) => d.name === node.name || d.name === shortName,
			);
			if (!node.isFunc && onSelectDependency && matchingDeps.length === 1) {
				const dep = matchingDeps[0];
				return mEl(
					'mi',
					{
						key,
						mathvariant: 'normal',
						role: 'button',
						tabIndex: 0,
						title: `${dep.entity}.${dep.name}`,
						'aria-label': `Inspect ${dep.entity}.${dep.name}`,
						onClick: () => onSelectDependency(dep),
						onKeyDown: (ev: { key: string; preventDefault: () => void }) => {
							if (ev.key === 'Enter' || ev.key === ' ') {
								ev.preventDefault();
								onSelectDependency(dep);
							}
						},
						className:
							'cursor-pointer font-mono text-link underline decoration-dotted hover:text-link-hover',
					},
					node.name,
				);
			}
			return mEl(
				'mi',
				{
					key,
					mathvariant: 'normal',
					className: node.isFunc ? 'font-semibold text-heading' : 'font-mono text-body',
				},
				node.name,
			);
		});

	if (compact) {
		return (
			<div className="pointer-events-none max-h-9 overflow-hidden text-[11px] leading-tight text-heading">
				{mEl('math', { display: 'inline' }, mEl('mrow', null, ...renderList(nodes, 'mc')))}
			</div>
		);
	}

	return (
		<div className="overflow-x-auto rounded-md border border-divider bg-surface-system px-3 py-2 text-sm text-heading">
			{mEl('math', { display: 'block' }, mEl('mrow', null, ...renderList(nodes, 'm')))}
		</div>
	);
};
