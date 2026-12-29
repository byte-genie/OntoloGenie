// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import { NextResponse } from 'next/server';
import { withPermission } from '@/auth/with-auth';
import { PROXY_CACHE_CONTROL } from '@/auth/proxy-backend';
import { getPrisma } from '@/lib/prisma';
import type { DashboardDocument, DashboardTile } from '@/types/dashboard';

const dashboardKey = (userId: string) => `bi_dashboard:${userId}`;

const emptyDashboard = (): DashboardDocument => ({
	title: 'Executive BI Dashboard',
	updatedAt: new Date().toISOString(),
	tiles: [],
});

export async function readUserDashboard(userId: string): Promise<DashboardDocument> {
	const row = await getPrisma().configuration.findUnique({
		where: { key: dashboardKey(userId) },
	});
	if (!row?.value) return emptyDashboard();
	try {
		const parsed = JSON.parse(row.value) as Partial<DashboardDocument>;
		return {
			title:
				typeof parsed.title === 'string' && parsed.title.trim()
					? parsed.title.trim()
					: 'Executive BI Dashboard',
			updatedAt: parsed.updatedAt || new Date().toISOString(),
			tiles: Array.isArray(parsed.tiles) ? parsed.tiles : [],
		};
	} catch {
		return emptyDashboard();
	}
}

export async function writeUserDashboard(
	userId: string,
	doc: DashboardDocument,
): Promise<DashboardDocument> {
	const next: DashboardDocument = {
		title: doc.title?.trim() || 'Executive BI Dashboard',
		updatedAt: new Date().toISOString(),
		tiles: doc.tiles,
	};
	const serialized = JSON.stringify(next);
	await getPrisma().configuration.upsert({
		where: { key: dashboardKey(userId) },
		create: { key: dashboardKey(userId), value: serialized },
		update: { value: serialized },
	});
	return next;
}

const jsonNoStore = (data: unknown, status = 200) =>
	NextResponse.json(data, {
		status,
		headers: { 'Cache-Control': PROXY_CACHE_CONTROL },
	});

export const GET = withPermission({ catalog: ['read'] })(async (_req, { user }) => {
	const doc = await readUserDashboard(user.id);
	return jsonNoStore(doc);
});

export const POST = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const incoming = (await req.json()) as Partial<DashboardTile>;
	if (!incoming.question?.trim() && !incoming.chartContent && !incoming.sqlResponse) {
		return jsonNoStore({ message: 'Tile requires a question, chart, or SQL result.' }, 400);
	}
	const now = new Date().toISOString();
	const tileId = incoming.id?.trim() || crypto.randomUUID();
	const tile: DashboardTile = {
		id: tileId,
		title:
			incoming.title?.trim() ||
			incoming.question?.trim()?.slice(0, 72) ||
			'Pinned Analysis',
		subtitle: incoming.subtitle?.trim() || undefined,
		question: incoming.question?.trim() || incoming.title?.trim() || 'Pinned Analysis',
		targetDb: incoming.targetDb ?? null,
		width: incoming.width === 'full' ? 'full' : 'half',
		chartContent: incoming.chartContent ?? null,
		sqlResponse: incoming.sqlResponse ?? null,
		sql: incoming.sql ?? null,
		description: incoming.description ?? null,
		assumptions: Array.isArray(incoming.assumptions) ? incoming.assumptions : [],
		thoughts: incoming.thoughts ?? null,
		createdAt: incoming.createdAt || now,
		updatedAt: now,
	};

	const current = await readUserDashboard(user.id);
	const existingIdx = current.tiles.findIndex((t) => t.id === tile.id);
	const nextTiles =
		existingIdx >= 0
			? current.tiles.map((t, i) => (i === existingIdx ? tile : t))
			: [...current.tiles, tile];

	const saved = await writeUserDashboard(user.id, {
		...current,
		tiles: nextTiles,
	});
	return jsonNoStore({ dashboard: saved, tile });
});

export const PUT = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const body = (await req.json()) as Partial<DashboardDocument>;
	const current = await readUserDashboard(user.id);
	const saved = await writeUserDashboard(user.id, {
		title: typeof body.title === 'string' ? body.title : current.title,
		updatedAt: new Date().toISOString(),
		tiles: Array.isArray(body.tiles) ? body.tiles : current.tiles,
	});
	return jsonNoStore(saved);
});

export const DELETE = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const url = new URL(req.url);
	const tileId = url.searchParams.get('tileId');
	const clearAll = url.searchParams.get('all') === 'true';
	const current = await readUserDashboard(user.id);

	if (clearAll) {
		const saved = await writeUserDashboard(user.id, { ...current, tiles: [] });
		return jsonNoStore(saved);
	}
	if (!tileId) {
		return jsonNoStore({ message: 'Missing tileId parameter.' }, 400);
	}
	const saved = await writeUserDashboard(user.id, {
		...current,
		tiles: current.tiles.filter((t) => t.id !== tileId),
	});
	return jsonNoStore(saved);
});
