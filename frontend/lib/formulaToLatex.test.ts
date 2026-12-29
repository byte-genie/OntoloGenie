// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { compileFormulaForKatex, formulaToLatex, mathQuotes } from './formulaToLatex';

const renderStrict = (latex: string, displayMode = true) =>
	katex.renderToString(mathQuotes(latex), {
		displayMode,
		throwOnError: true,
		strict: false,
		trust: ({ command, url }: { command: string; url?: string }) =>
			command === '\\href' && Boolean(url && /^#math-ref-\d+$/.test(url)),
	});

describe('formulaToLatex & compileFormulaForKatex', () => {
	it('renders nested IF chains as piecewise cases with curly brace', () => {
		const formula =
			"IF((outstanding_dynamics_invoices.di.days_overdue <= 0), 'Current', IF((outstanding_dynamics_invoices.di.days_overdue <= 30), '1-30 Days', IF((outstanding_dynamics_invoices.di.days_overdue <= 60), '31-60 Days', '61+ Days')))";
		const tex = formulaToLatex(formula);
		expect(tex).toContain('\\begin{cases}');
		expect(tex).toContain("\\text{‘Current’}, & \\text{if } \\mathrm{days\\_overdue} \\le 0");
		expect(tex).toContain("\\text{‘61+ Days’}, & \\text{otherwise}");
		expect(tex).not.toContain('outstanding_dynamics_invoices');
		expect(() => renderStrict(tex)).not.toThrow();
	});

	it('renders CASE WHEN ... ELSE ... END as piecewise cases', () => {
		const formula =
			"CASE WHEN margin < 0 THEN 'Loss' WHEN margin < 0.2 THEN 'Low' ELSE 'Healthy' END";
		const tex = formulaToLatex(formula);
		expect(tex).toContain('\\begin{cases}');
		expect(tex).toContain("\\text{‘Loss’}, & \\text{if } \\mathrm{margin} < 0");
		expect(tex).toContain("\\text{‘Healthy’}, & \\text{otherwise}");
		expect(() => renderStrict(tex)).not.toThrow();
	});

	it('de-parenthesizes arithmetic/comparison precedence and aligns long OR rules', () => {
		const formula =
			'(((dynamics_inventory_spares.quantity_on_hand - dynamics_inventory_spares.quantity_reserved) <= dynamics_inventory_spares.reorder_point) or ((dynamics_inventory_spares.quantity_on_hand - dynamics_inventory_spares.quantity_reserved) <= dynamics_inventory_spares.safety_stock))';
		const tex = formulaToLatex(formula);
		expect(tex).toContain('\\begin{aligned}');
		expect(tex).toContain(
			'&\\mathrm{quantity\\_on\\_hand} - \\mathrm{quantity\\_reserved} \\le \\mathrm{reorder\\_point}',
		);
		expect(tex).toContain(
			'\\lor\\; &\\mathrm{quantity\\_on\\_hand} - \\mathrm{quantity\\_reserved} \\le \\mathrm{safety\\_stock}',
		);
		expect(tex).not.toContain('((');
		expect(() => renderStrict(tex)).not.toThrow();
	});

	it('collapses repeated status equalities into set membership and aligns compound ANDs', () => {
		const formula =
			"((((((active_service_tickets.zt.status == 'Open') or (active_service_tickets.zt.status == 'In Progress')) or (active_service_tickets.zt.status == 'Escalated')) and (active_service_tickets.zt.age_hours >= (0.8 * active_service_tickets.zt.sla_target_hours))) and (active_service_tickets.zt.age_hours <= active_service_tickets.zt.sla_target_hours)))";
		const tex = formulaToLatex(formula);
		expect(tex).toContain('\\in \\left\\{');
		expect(tex).toContain('\\begin{aligned}');
		expect(tex).toContain('0.8 \\cdot \\mathrm{sla\\_target\\_hours}');
		expect(() => renderStrict(tex)).not.toThrow();
	});

	it('preserves required subtraction parentheses on right-hand side', () => {
		const tex = formulaToLatex('gross_revenue - (cogs + discounts)');
		expect(tex).toBe('\\mathrm{gross\\_revenue} - (\\mathrm{cogs} + \\mathrm{discounts})');
		expect(() => renderStrict(tex)).not.toThrow();
	});

	it('keeps table qualifier when two sources share the same column name and links each accurately', () => {
		const formula =
			'(SUM(issued_dynamics_invoices.di.recognized_revenue) + SUM(issued_zoho_invoices.zi.Recognized_Revenue))';
		const deps = [
			{ entity: 'dynamics_invoices', name: 'recognized_revenue', kind: 'column' },
			{ entity: 'zoho_invoices', name: 'Recognized_Revenue', kind: 'column' },
		];
		const compiled = compileFormulaForKatex(formula, null, { dependencies: deps });
		expect(compiled.latex).toContain('di.recognized\\_revenue');
		expect(compiled.latex).toContain('zi.Recognized\\_Revenue');
		expect(compiled.links).toHaveLength(2);
		expect(compiled.links[0].entity).toBe('dynamics_invoices');
		expect(compiled.links[1].entity).toBe('zoho_invoices');
		expect(() => renderStrict(compiled.latex)).not.toThrow();
	});

	it('renders compact single-line previews cleanly without multiline blocks', () => {
		const formula =
			"IF((di.days_overdue <= 0), 'Current', IF((di.days_overdue <= 30), '1-30 Days', '31+ Days'))";
		const compactTex = formulaToLatex(formula, { compact: true });
		expect(compactTex).not.toContain('\\begin{cases}');
		expect(compactTex).toContain('\\dots');
		expect(() => renderStrict(compactTex, false)).not.toThrow();
	});
});
