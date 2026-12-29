// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DashboardsView } from '@/components/dashboardsPage/DashboardsView';

export const metadata: Metadata = {
	title: 'Dashboards',
};

export default function DashboardsPage() {
	return (
		<Suspense
			fallback={
				<div className="flex h-full items-center justify-center bg-surface-system text-sm text-secondary">
					Loading Dashboards…
				</div>
			}
		>
			<DashboardsView />
		</Suspense>
	);
}
