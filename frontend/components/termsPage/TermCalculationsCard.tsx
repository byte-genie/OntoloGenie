// SPDX-License-Identifier: Apache-2.0
'use client';

import { useEffect, useState } from 'react';
import { requests } from '@/api/requests';
import { termsApi } from '@/api/terms';
import { FormulaBlock } from '@/common/FormulaBlock';
import type { SemanticCalculation } from '@/types/engines';

export type TermCalculationsCardProps = {
	termId: string;
};

/**
 * Displays formal calculations (metrics, calculated columns, business rules)
 * discovered for the tables represented by a Glossary Term.
 */
export const TermCalculationsCard = ({ termId }: TermCalculationsCardProps) => {
	const [items, setItems] = useState<SemanticCalculation[]>([]);

	useEffect(() => {
		let active = true;
		void (async () => {
			const termRes = await termsApi.get(termId);
			if (!active || termRes.error) return;
			const tables = termRes.data.tables ?? [];
			if (tables.length === 0) {
				setItems([]);
				return;
			}
			const tableIdSet = new Set(tables.map((t) => t.id));
			const dbIds = Array.from(new Set(tables.map((t) => t.db_id)));
			const allCalcs: SemanticCalculation[] = [];
			for (const dbId of dbIds) {
				const res = await requests.get<SemanticCalculation[]>(
					`engines/databases/${encodeURIComponent(dbId)}/calculations`,
				);
				if (!res.error && Array.isArray(res)) {
					for (const calc of res) {
						if (calc.table_id && tableIdSet.has(calc.table_id)) {
							allCalcs.push(calc);
						}
					}
				}
			}
			if (active) setItems(allCalcs);
		})();
		return () => {
			active = false;
		};
	}, [termId]);

	if (items.length === 0) return null;

	return (
		<section
			aria-label="Formal Calculations and Business Rules"
			className="mx-auto mb-10 w-full max-w-[1160px] px-10"
		>
			<div className="flex flex-col gap-3 rounded-lg border border-divider bg-surface-default p-5">
				<h2 className="text-base font-semibold text-heading">
					Formal Calculations & Business Rules ({items.length})
				</h2>
				<div className="flex flex-col gap-3">
					{items.map((calc) => (
						<div
							key={calc.id}
							className="flex flex-col gap-2 rounded-md border border-divider bg-surface-system p-4"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-sm font-semibold text-heading">
									{calc.name}
								</span>
								<div className="flex items-center gap-2 text-xs text-secondary">
									{calc.scope && <span>Scope: {calc.scope}</span>}
									{calc.grain && <span>Grain: {calc.grain}</span>}
									<span className="rounded bg-surface-default px-2 py-0.5 uppercase">
										{calc.kind.replace('_', ' ')}
									</span>
								</div>
							</div>
							{calc.description && (
								<p className="text-xs text-secondary">{calc.description}</p>
							)}
							<FormulaBlock
								formula={calc.formula}
								latex={calc.latex}
								dependencies={calc.dependencies}
							/>
						</div>
					))}
				</div>
			</div>
		</section>
	);
};
