// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import { NextResponse } from 'next/server';
import { withPermission } from '@/auth/with-auth';
import { PROXY_CACHE_CONTROL } from '@/auth/proxy-backend';
import { getPrisma } from '@/lib/prisma';
import type {
	DashboardApiResponse,
	DashboardDocument,
	DashboardStore,
	DashboardTile,
} from '@/types/dashboard';

const dashboardKey = (userId: string) => `bi_dashboard:${userId}`;

export const createEmptyDashboard = (
	title = 'Executive BI Dashboard',
	id = 'default',
): DashboardDocument => ({
	id,
	title: title.trim() || 'Untitled Dashboard',
	updatedAt: new Date().toISOString(),
	tiles: [],
});

export async function readUserDashboardStore(userId: string): Promise<DashboardStore> {
	const row = await getPrisma().configuration.findUnique({
		where: { key: dashboardKey(userId) },
	});
	if (!row?.value) {
		const initial = createEmptyDashboard();
		return { activeDashboardId: initial.id, dashboards: [initial] };
	}
	try {
		const parsed = JSON.parse(row.value) as Record<string, unknown>;
		// Multi-dashboard store format
		if (Array.isArray(parsed.dashboards) && parsed.dashboards.length > 0) {
			const dashboards: DashboardDocument[] = parsed.dashboards.map((raw, idx) => {
				const d = raw as Partial<DashboardDocument>;
				return {
					id: typeof d.id === 'string' && d.id.trim() ? d.id.trim() : `dash-${idx + 1}`,
					title:
						typeof d.title === 'string' && d.title.trim()
							? d.title.trim()
							: `Dashboard ${idx + 1}`,
					updatedAt: d.updatedAt || new Date().toISOString(),
					tiles: Array.isArray(d.tiles) ? d.tiles : [],
				};
			});
			const requestedActive =
				typeof parsed.activeDashboardId === 'string' ? parsed.activeDashboardId : '';
			const activeDashboardId = dashboards.some((d) => d.id === requestedActive)
				? requestedActive
				: dashboards[0].id;
			return { activeDashboardId, dashboards };
		}

		// Legacy single-dashboard migration (preserves existing tiles seamlessly)
		const legacy = parsed as Partial<DashboardDocument>;
		const migrated: DashboardDocument = {
			id: 'default',
			title:
				typeof legacy.title === 'string' && legacy.title.trim()
					? legacy.title.trim()
					: 'Executive BI Dashboard',
			updatedAt: legacy.updatedAt || new Date().toISOString(),
			tiles: Array.isArray(legacy.tiles) ? legacy.tiles : [],
		};
		return { activeDashboardId: migrated.id, dashboards: [migrated] };
	} catch {
		const fallback = createEmptyDashboard();
		return { activeDashboardId: fallback.id, dashboards: [fallback] };
	}
}

export async function writeUserDashboardStore(
	userId: string,
	store: DashboardStore,
): Promise<DashboardStore> {
	const dashboards =
		store.dashboards.length > 0 ? store.dashboards : [createEmptyDashboard()];
	const activeDashboardId = dashboards.some((d) => d.id === store.activeDashboardId)
		? store.activeDashboardId
		: dashboards[0].id;
	const normalized: DashboardStore = { activeDashboardId, dashboards };
	const serialized = JSON.stringify(normalized);
	await getPrisma().configuration.upsert({
		where: { key: dashboardKey(userId) },
		create: { key: dashboardKey(userId), value: serialized },
		update: { value: serialized },
	});
	return normalized;
}

export const resolveTargetDashboard = (
	store: DashboardStore,
	dashboardId?: string | null,
): DashboardDocument => {
	if (dashboardId) {
		const found = store.dashboards.find((d) => d.id === dashboardId);
		if (found) return found;
	}
	return (
		store.dashboards.find((d) => d.id === store.activeDashboardId) ?? store.dashboards[0]
	);
};

const toApiResponse = (
	store: DashboardStore,
	targetId?: string | null,
	tile?: DashboardTile,
): DashboardApiResponse => ({
	activeDashboardId: store.activeDashboardId,
	dashboards: store.dashboards,
	dashboard: resolveTargetDashboard(store, targetId),
	...(tile ? { tile } : {}),
});

const jsonNoStore = (data: unknown, status = 200) =>
	NextResponse.json(data, {
		status,
		headers: { 'Cache-Control': PROXY_CACHE_CONTROL },
	});

export const GET = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const url = new URL(req.url);
	const requestedId = url.searchParams.get('dashboardId');
	const store = await readUserDashboardStore(user.id);
	return jsonNoStore(toApiResponse(store, requestedId));
});

export const POST = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const incoming = (await req.json()) as Partial<DashboardTile> & {
		action?: 'create';
		dashboardId?: string;
		newDashboardTitle?: string;
	};
	const store = await readUserDashboardStore(user.id);

	// 1. Create an empty new dashboard
	if (incoming.action === 'create') {
		const created = createEmptyDashboard(
			incoming.title || `Dashboard ${store.dashboards.length + 1}`,
			crypto.randomUUID(),
		);
		const saved = await writeUserDashboardStore(user.id, {
			activeDashboardId: created.id,
			dashboards: [...store.dashboards, created],
		});
		return jsonNoStore(toApiResponse(saved, created.id));
	}

	// 2. Pin a tile to an existing or newly-created dashboard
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

	let dashboards = [...store.dashboards];
	let targetId = incoming.dashboardId?.trim() || store.activeDashboardId;

	if (incoming.newDashboardTitle?.trim()) {
		const created = createEmptyDashboard(
			incoming.newDashboardTitle.trim(),
			crypto.randomUUID(),
		);
		dashboards = [...dashboards, created];
		targetId = created.id;
	} else if (!dashboards.some((d) => d.id === targetId)) {
		targetId = dashboards[0].id;
	}

	const updatedDashboards = dashboards.map((d) => {
		if (d.id !== targetId) return d;
		const existingIdx = d.tiles.findIndex((t) => t.id === tile.id);
		const nextTiles =
			existingIdx >= 0
				? d.tiles.map((t, i) => (i === existingIdx ? tile : t))
				: [...d.tiles, tile];
		return { ...d, updatedAt: now, tiles: nextTiles };
	});

	const saved = await writeUserDashboardStore(user.id, {
		activeDashboardId: targetId,
		dashboards: updatedDashboards,
	});
	return jsonNoStore(toApiResponse(saved, targetId, tile));
});

export const PUT = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const body = (await req.json()) as {
		dashboardId?: string;
		activeDashboardId?: string;
		title?: string;
		tiles?: DashboardTile[];
	};
	const store = await readUserDashboardStore(user.id);
	const targetId = body.dashboardId || body.activeDashboardId || store.activeDashboardId;
	const now = new Date().toISOString();

	const updatedDashboards = store.dashboards.map((d) => {
		if (d.id !== targetId) return d;
		return {
			...d,
			title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : d.title,
			updatedAt: body.title !== undefined || body.tiles !== undefined ? now : d.updatedAt,
			tiles: Array.isArray(body.tiles) ? body.tiles : d.tiles,
		};
	});

	const nextActive =
		body.activeDashboardId && updatedDashboards.some((d) => d.id === body.activeDashboardId)
			? body.activeDashboardId
			: targetId;

	const saved = await writeUserDashboardStore(user.id, {
		activeDashboardId: nextActive,
		dashboards: updatedDashboards,
	});
	return jsonNoStore(toApiResponse(saved, nextActive));
});

export const DELETE = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const url = new URL(req.url);
	const dashboardId = url.searchParams.get('dashboardId');
	const deleteDashboard = url.searchParams.get('deleteDashboard') === 'true';
	const tileId = url.searchParams.get('tileId');
	const clearAll = url.searchParams.get('all') === 'true';
	const store = await readUserDashboardStore(user.id);
	const targetId = dashboardId || store.activeDashboardId;

	if (deleteDashboard) {
		const remaining = store.dashboards.filter((d) => d.id !== targetId);
		const finalDashboards =
			remaining.length > 0 ? remaining : [createEmptyDashboard('Executive BI Dashboard', crypto.randomUUID())];
		const nextActive = finalDashboards.some((d) => d.id === store.activeDashboardId)
			? store.activeDashboardId
			: finalDashboards[0].id;
		const saved = await writeUserDashboardStore(user.id, {
			activeDashboardId: nextActive,
			dashboards: finalDashboards,
		});
		return jsonNoStore(toApiResponse(saved, nextActive));
	}

	const now = new Date().toISOString();
	if (clearAll) {
		const saved = await writeUserDashboardStore(user.id, {
			...store,
			dashboards: store.dashboards.map((d) =>
				d.id === targetId ? { ...d, updatedAt: now, tiles: [] } : d,
			),
		});
		return jsonNoStore(toApiResponse(saved, targetId));
	}

	if (!tileId) {
		return jsonNoStore({ message: 'Missing tileId parameter.' }, 400);
	}
	const saved = await writeUserDashboardStore(user.id, {
		...store,
		dashboards: store.dashboards.map((d) =>
			d.id === targetId
				? { ...d, updatedAt: now, tiles: d.tiles.filter((t) => t.id !== tileId) }
				: d,
		),
	});
	return jsonNoStore(toApiResponse(saved, targetId));
});
