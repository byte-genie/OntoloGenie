// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

export type DashboardTile = {
	id: string;
	title: string;
	subtitle?: string;
	question: string;
	targetDb?: string | null;
	width: 'half' | 'full';
	/** Fenced ```chart JSON block or bare chart spec string. */
	chartContent?: string | null;
	/** Raw JSON records fallback when the result is a detail table. */
	sqlResponse?: string | null;
	sql?: string | null;
	description?: string | null;
	assumptions?: string[];
	thoughts?: string | null;
	createdAt: string;
	updatedAt: string;
};

export type DashboardDocument = {
	id: string;
	title: string;
	updatedAt: string;
	tiles: DashboardTile[];
};

export type DashboardStore = {
	activeDashboardId: string;
	dashboards: DashboardDocument[];
};

export type DashboardApiResponse = {
	activeDashboardId: string;
	dashboards: DashboardDocument[];
	dashboard: DashboardDocument;
	tile?: DashboardTile;
};
