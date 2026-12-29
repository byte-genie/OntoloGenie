// SPDX-FileCopyrightText: Copyright (c) 2025-2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

'use client';

import type { FC } from 'react';
import { Hint } from '@/common/Hint';
import { Icon, IconName } from '@/common/icons';
import { downloadCsv } from './export-csv';
import type { ChartSpec } from './types';

export type ChartViewMode = 'chart' | 'table';

/** Compact header controls: in-place Chart | Table switcher + CSV export. */
export const ChartToolbar: FC<{
	spec: ChartSpec;
	viewMode: ChartViewMode;
	dataId: string;
	onViewModeChange: (mode: ChartViewMode) => void;
}> = ({ spec, viewMode, dataId, onViewModeChange }) => (
	<div className="flex shrink-0 items-center gap-1.5">
		<div
			role="group"
			aria-label="Visualization mode"
			className="inline-flex rounded-lg border border-divider bg-surface-system p-0.5 text-xs"
		>
			<button
				type="button"
				aria-pressed={viewMode === 'chart'}
				onClick={() => onViewModeChange('chart')}
				className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
					viewMode === 'chart'
						? 'bg-surface-default text-heading shadow-xs'
						: 'text-secondary hover:text-heading'
				}`}
			>
				<Icon name={IconName.ChartBar} className="h-3.5 w-3.5" />
				Chart
			</button>
			<button
				type="button"
				aria-pressed={viewMode === 'table'}
				aria-controls={viewMode === 'table' ? dataId : undefined}
				onClick={() => onViewModeChange('table')}
				className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
					viewMode === 'table'
						? 'bg-surface-default text-heading shadow-xs'
						: 'text-secondary hover:text-heading'
				}`}
			>
				<Icon name={IconName.Table} className="h-3.5 w-3.5" />
				Table
			</button>
		</div>

		<Hint text="Download chart data as CSV">
			<button
				type="button"
				aria-label="Download CSV"
				onClick={() => downloadCsv(spec)}
				className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-lg border border-divider bg-surface-default px-2 text-[11px] font-semibold text-heading transition-colors hover:bg-surface-header"
			>
				<Icon name={IconName.Download} className="h-3.5 w-3.5 text-secondary" />
				CSV
			</button>
		</Hint>
	</div>
);
