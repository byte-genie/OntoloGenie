// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import { NextResponse } from 'next/server';
import { withPermission } from '@/auth/with-auth';
import { PROXY_CACHE_CONTROL } from '@/auth/proxy-backend';
import { buildInternalIdentityHeaders } from '@/lib/internalIdentity';
import type { DashboardTile } from '@/types/dashboard';
import {
	readUserDashboardStore,
	resolveTargetDashboard,
	writeUserDashboardStore,
} from '../route';

const PYTHON_API_URL = process.env.PYTHON_API_URL ?? 'http://127.0.0.1:3101';

const parseStructuredAnswer = (rawResponse: string, fallbackSql?: string) => {
	let working = (rawResponse || '').trim();
	let sql = fallbackSql?.trim() || null;

	const sqlFence = /\n*```sql\s*\n([\s\S]*?)```\s*$/i.exec(working);
	if (sqlFence) {
		if (!sql) sql = sqlFence[1].trim() || null;
		working = working.slice(0, sqlFence.index).trim();
	}

	let assumptions: string[] = [];
	const assumptionMatch =
		/(?:^|\n\n)\*\*Assumptions (?:applied|considered):\*\*\s*\n([\s\S]*?)$/i.exec(working);
	if (assumptionMatch) {
		assumptions = assumptionMatch[1]
			.split('\n')
			.map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
			.filter(Boolean);
		working = working.slice(0, assumptionMatch.index).trim();
	}

	return {
		description: working || null,
		assumptions,
		sql,
	};
};

async function runStatelessTileQuery(
	userId: string,
	question: string,
	targetDb?: string | null,
): Promise<{
	chartContent: string | null;
	sqlResponse: string | null;
	sql: string | null;
	description: string | null;
	assumptions: string[];
	thoughts: string | null;
	resolvedDb: string | null;
}> {
	const headers: Record<string, string> = {
		Accept: 'text/event-stream, application/json',
		'Content-Type': 'application/json',
		...buildInternalIdentityHeaders(userId),
	};

	const upstream = await fetch(`${PYTHON_API_URL}/api/chat/completions`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			engine: 'bytegenie',
			question,
			target_db: targetDb || null,
		}),
	});

	if (!upstream.ok) {
		const errBody = (await upstream.json().catch(() => ({}))) as { detail?: string };
		throw new Error(errBody.detail || `Query failed (${upstream.status})`);
	}

	type SseResultPayload = {
		answer?: {
			response?: string;
			sql_code?: string;
			sql_response_from_db?: unknown;
			chart_specs?: unknown[];
			thoughts?: string;
		};
		target_db?: string | null;
	};
	const sseText = await upstream.text();
	let resultEvent: SseResultPayload | null = null;
	let errorMessage: string | null = null;
	const stepThoughts: string[] = [];
	let latestSql: string | null = null;

	for (const block of sseText.split('\n\n')) {
		for (const line of block.split('\n')) {
			if (!line.startsWith('data: ')) continue;
			const payloadStr = line.slice(6).trim();
			if (!payloadStr || payloadStr === '[DONE]') continue;
			try {
				const ev = JSON.parse(payloadStr) as Record<string, unknown>;
				if (ev.type === 'error' && typeof ev.message === 'string') {
					errorMessage = ev.message;
				} else if (ev.type === 'sql' && typeof ev.sql === 'string') {
					latestSql = ev.sql;
				} else if (ev.type === 'step' && typeof ev.thought === 'string' && ev.thought) {
					stepThoughts.push(ev.thought);
				} else if (ev.type === 'result') {
					resultEvent = ev as unknown as SseResultPayload;
				}
			} catch {
				// ignore malformed frame
			}
		}
	}

	if (errorMessage) {
		throw new Error(errorMessage);
	}
	if (!resultEvent?.answer) {
		throw new Error('Query returned no answer.');
	}

	const answer = resultEvent.answer;
	const parsed = parseStructuredAnswer(
		answer.response || '',
		answer.sql_code || latestSql || undefined,
	);
	const rawDbRows = answer.sql_response_from_db;

	let chartContent: string | null = null;
	let sqlResponse: string | null = null;

	if (rawDbRows != null) {
		const vizRes = await fetch(`${PYTHON_API_URL}/api/chat/visualize-deterministic`, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				...buildInternalIdentityHeaders(userId),
			},
			body: JSON.stringify({
				question,
				sql: parsed.sql || '',
				sql_response_from_db: rawDbRows,
				chart_specs: Array.isArray(answer.chart_specs) ? answer.chart_specs : null,
			}),
		});
		if (vizRes.ok) {
			const vizBody = (await vizRes.json()) as {
				content?: string;
				sql_response?: string | null;
			};
			chartContent = vizBody.content?.trim() || null;
			sqlResponse = vizBody.sql_response ?? null;
		}
		if (!chartContent && !sqlResponse) {
			sqlResponse = typeof rawDbRows === 'string' ? rawDbRows : JSON.stringify(rawDbRows);
		}
	}

	return {
		chartContent,
		sqlResponse,
		sql: parsed.sql,
		description: parsed.description,
		assumptions: parsed.assumptions,
		thoughts: answer.thoughts || (stepThoughts.length ? stepThoughts.join('\n') : null),
		resolvedDb: resultEvent.target_db ?? targetDb ?? null,
	};
}

export const POST = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const body = (await req.json()) as {
		dashboardId?: string;
		tileId?: string;
		question?: string;
		title?: string;
		targetDb?: string | null;
		width?: 'half' | 'full';
	};

	const store = await readUserDashboardStore(user.id);
	const targetDashboard = resolveTargetDashboard(store, body.dashboardId);

	// Mode A: Refresh an existing tile by ID
	if (body.tileId) {
		const existing = targetDashboard.tiles.find((t) => t.id === body.tileId);
		if (!existing) {
			return NextResponse.json(
				{ message: 'Tile not found.' },
				{ status: 404, headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
			);
		}
		try {
			const fresh = await runStatelessTileQuery(
				user.id,
				existing.question,
				existing.targetDb,
			);
			const now = new Date().toISOString();
			const updatedTile: DashboardTile = {
				...existing,
				chartContent: fresh.chartContent,
				sqlResponse: fresh.sqlResponse,
				sql: fresh.sql,
				description: fresh.description,
				assumptions: fresh.assumptions,
				thoughts: fresh.thoughts,
				targetDb: fresh.resolvedDb,
				updatedAt: now,
			};
			const saved = await writeUserDashboardStore(user.id, {
				activeDashboardId: targetDashboard.id,
				dashboards: store.dashboards.map((d) =>
					d.id === targetDashboard.id
						? {
								...d,
								updatedAt: now,
								tiles: d.tiles.map((t) =>
									t.id === existing.id ? updatedTile : t,
								),
							}
						: d,
				),
			});
			return NextResponse.json(
				{
					activeDashboardId: saved.activeDashboardId,
					dashboards: saved.dashboards,
					dashboard: resolveTargetDashboard(saved, targetDashboard.id),
					tile: updatedTile,
				},
				{ headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
			);
		} catch (err) {
			return NextResponse.json(
				{ message: err instanceof Error ? err.message : 'Tile refresh failed' },
				{ status: 502, headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
			);
		}
	}

	// Mode B: Ask & Pin a brand-new question directly onto the target dashboard
	const q = body.question?.trim();
	if (!q) {
		return NextResponse.json(
			{ message: 'Provide either tileId or question.' },
			{ status: 400, headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
		);
	}

	try {
		const fresh = await runStatelessTileQuery(user.id, q, body.targetDb);
		const now = new Date().toISOString();
		const newTile: DashboardTile = {
			id: crypto.randomUUID(),
			title: body.title?.trim() || q.replace(/[?.!]+$/, ''),
			question: q,
			targetDb: fresh.resolvedDb,
			width: body.width === 'full' ? 'full' : 'half',
			chartContent: fresh.chartContent,
			sqlResponse: fresh.sqlResponse,
			sql: fresh.sql,
			description: fresh.description,
			assumptions: fresh.assumptions,
			thoughts: fresh.thoughts,
			createdAt: now,
			updatedAt: now,
		};
		const saved = await writeUserDashboardStore(user.id, {
			activeDashboardId: targetDashboard.id,
			dashboards: store.dashboards.map((d) =>
				d.id === targetDashboard.id
					? { ...d, updatedAt: now, tiles: [...d.tiles, newTile] }
					: d,
			),
		});
		return NextResponse.json(
			{
				activeDashboardId: saved.activeDashboardId,
				dashboards: saved.dashboards,
				dashboard: resolveTargetDashboard(saved, targetDashboard.id),
				tile: newTile,
			},
			{ headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
		);
	} catch (err) {
		return NextResponse.json(
			{ message: err instanceof Error ? err.message : 'Dashboard query failed' },
			{ status: 502, headers: { 'Cache-Control': PROXY_CACHE_CONTROL } },
		);
	}
});
