// SPDX-License-Identifier: Apache-2.0
'use client';

import { useLayoutEffect, useMemo, useRef, type MouseEvent } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import type { CalculationDependency } from '@/types/engines';
import { compileFormulaForKatex, mathQuotes } from '@/lib/formulaToLatex';

export type FormulaBlockProps = {
	formula: string;
	latex?: string | null;
	dependencies?: CalculationDependency[];
	onSelectDependency?: (dep: CalculationDependency) => void;
	compact?: boolean;
};

const LINK_PATTERN = /^#math-ref-(\d+)$/;

/**
 * Typesets semantic model formulas, conditional rules, and constraints via KaTeX,
 * rendering IF/CASE chains as piecewise `\begin{cases}` blocks, compound predicates
 * as `\begin{aligned}` rows, and column/metric references as interactive links.
 */
export const FormulaBlock = ({
	formula,
	latex,
	dependencies = [],
	onSelectDependency,
	compact = false,
}: FormulaBlockProps) => {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const interactiveDeps = onSelectDependency && !compact ? dependencies : [];

	const compiled = useMemo(
		() =>
			compileFormulaForKatex(formula, latex, {
				compact,
				dependencies: interactiveDeps,
			}),
		[formula, latex, compact, interactiveDeps],
	);

	const rendered = useMemo(() => {
		if (!compiled.latex) return { html: '', error: false };
		try {
			const html = katex.renderToString(mathQuotes(compiled.latex), {
				displayMode: !compact,
				throwOnError: true,
				strict: false,
				trust: ({ command, url }: { command: string; url?: string }) => {
					if (command !== '\\href' || !url) return false;
					const m = LINK_PATTERN.exec(url);
					return Boolean(m && compiled.links[Number(m[1])]);
				},
			});
			return { html, error: false };
		} catch {
			return { html: '', error: true };
		}
	}, [compiled, compact]);

	useLayoutEffect(() => {
		const el = rootRef.current;
		if (!el || !rendered.html) return;
		// Keep MathML clean for screen readers without duplicate focusable anchors.
		el.querySelectorAll('.katex-mathml [href]').forEach((node) =>
			node.removeAttribute('href'),
		);
		const htmlLayer = el.querySelector('.katex-html');
		if (compiled.links.length > 0) {
			htmlLayer?.removeAttribute('aria-hidden');
		}
		htmlLayer?.querySelectorAll<HTMLAnchorElement>('a').forEach((anchor) => {
			const match = LINK_PATTERN.exec(anchor.getAttribute('href') ?? '');
			const dep = match ? compiled.links[Number(match[1])] : undefined;
			if (!dep) return;
			anchor.title = `${dep.entity}.${dep.name}`;
			anchor.setAttribute('aria-label', `Inspect ${dep.entity}.${dep.name}`);
			anchor.classList.add('og-katex-ref-link', 'nodrag', 'nopan');
		});
	}, [rendered.html, compiled.links]);

	if (!compiled.latex && !formula.trim()) {
		return <span className="text-xs text-secondary">—</span>;
	}

	if (rendered.error || !rendered.html) {
		const fallbackText = formula.trim() || (latex ?? '').trim();
		if (compact) {
			return (
				<span className="block truncate font-mono text-[10.5px] text-body">
					{fallbackText}
				</span>
			);
		}
		return (
			<code className="block overflow-x-auto rounded bg-surface-system px-3 py-2 font-mono text-xs text-heading">
				{fallbackText}
			</code>
		);
	}

	const handleClick = (ev: MouseEvent<HTMLDivElement>) => {
		if (!onSelectDependency || compiled.links.length === 0) return;
		const target = ev.target as HTMLElement | null;
		const anchor = target?.closest<HTMLAnchorElement>('[href]');
		if (!anchor) return;
		const match = LINK_PATTERN.exec(anchor.getAttribute('href') ?? '');
		const dep = match ? compiled.links[Number(match[1])] : undefined;
		if (!dep) return;
		ev.preventDefault();
		ev.stopPropagation();
		onSelectDependency(dep);
	};

	if (compact) {
		return (
			<div
				ref={rootRef}
				className="og-katex-formula og-katex-compact pointer-events-none max-h-9 overflow-hidden text-[11px] leading-snug text-heading"
				dangerouslySetInnerHTML={{ __html: rendered.html }}
			/>
		);
	}

	return (
		<div
			ref={rootRef}
			onClick={handleClick}
			className="og-katex-formula overflow-x-auto rounded-md border border-divider bg-surface-system px-3.5 py-2.5 text-sm text-heading"
			dangerouslySetInnerHTML={{ __html: rendered.html }}
		/>
	);
};
