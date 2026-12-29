// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import { DashboardsView } from '@/components/dashboardsPage/DashboardsView';

export const metadata: Metadata = {
	title: 'Dashboards',
};

export default function DashboardsPage() {
	return <DashboardsView />;
}
