// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FormulaBlock } from '@/common/FormulaBlock';
import { SqlBlock } from '@/common/SqlBlock';
import { formatDate } from '@/common/date';
import { Icon, IconName } from '@/common/icons';
import { DynamicTable } from '@/components/chatPage/DynamicTable';
import { FormattedContent } from '@/components/chatPage/FormattedContent';
import type {
	PortableCalculation,
	PortableEntity,
	PortableSemanticModel,
} from '@/components/explorationPage/SemanticSwimlaneGraph';
import { parseSqlResponse } from '@/lib/parseSqlResponse';
import type {
	DashboardApiResponse,
	DashboardDocument,
	DashboardTile,
} from '@/types/dashboard';

const STARTER_BI_PROMPTS: { id: string; label: string; prompt: string }[] = [
	{
		id: 'rev_by_customer',
		label: 'Revenue & AR by Customer',
		prompt: 'What has been invoiced and what remains outstanding across active customer accounts by customer?',
	},
	{
		id: 'pipeline_by_stage',
		label: 'Sales Pipeline by Stage',
		prompt: 'What is our weighted sales pipeline and total deal amount by stage?',
	},
	{
		id: 'tickets_sla',
		label: 'Support Tickets & SLA Status',
		prompt: 'How many support tickets are open, closed, or breached SLA by priority?',
	},
	{
		id: 'spares_stockout',
		label: 'Inventory Valuation & Stockout Risk',
		prompt: 'What is our spare parts inventory valuation and available quantity by category?',
	},
	{
		id: 'contract_margin',
		label: 'Contract Revenue & Gross Margin',
		prompt: 'What is our recognized contract revenue, service cost, and gross margin amount?',
	},
];

const extractKpiOnly = (
	chartContent?: string | null,
): { title?: string; subtitle?: string; kpis: { label: string; value: string; sub?: string }[] } | null => {
	if (!chartContent) return null;
	const stripped = chartContent
		.trim()
		.replace(/^```(?:chart|json)?\s*/i, '')
		.replace(/\s*```$/, '')
		.trim();
	try {
		const parsed = JSON.parse(stripped) as Record<string, unknown>;
		if (
			Array.isArray(parsed.kpis) &&
			parsed.kpis.length > 0 &&
			!parsed.type &&
			!Array.isArray(parsed.data)
		) {
			return {
				title: typeof parsed.title === 'string' ? parsed.title : undefined,
				subtitle: typeof parsed.subtitle === 'string' ? parsed.subtitle : undefined,
				kpis: parsed.kpis as { label: string; value: string; sub?: string }[],
			};
		}
	} catch {
		return null;
	}
	return null;
};

const matchSemanticLineage = (
	tile: DashboardTile,
	model: PortableSemanticModel | null,
): {
	entities: PortableEntity[];
	calculations: PortableCalculation[];
} => {
	if (!model) return { entities: [], calculations: [] };
	const sqlHay = `${tile.sql ?? ''} ${tile.description ?? ''} ${tile.question ?? ''}`.toLowerCase();

	const matchedEntities = (model.entities ?? []).filter((ent) => {
		const candidates = [
			ent.table,
			`${ent.namespace}.${ent.table}`,
			ent.alias,
			ent.label,
		]
			.filter(Boolean)
			.map((s) => s.toLowerCase());
		return candidates.some((c) => c.length >= 3 && sqlHay.includes(c));
	});

	const matchedAliasSet = new Set(matchedEntities.map((e) => e.alias));
	const matchedCalcs = (model.calculations ?? []).filter((calc) => {
		const cName = calc.name.toLowerCase();
		const humanName = cName.replace(/_/g, ' ');
		if (sqlHay.includes(cName) || (humanName.length >= 6 && sqlHay.includes(humanName))) {
			return true;
		}
		if (calc.entity && matchedAliasSet.has(calc.entity)) {
			const colsInFormula = (calc.dependencies ?? []).map((d) => d.name.toLowerCase());
			return colsInFormula.length > 0 && colsInFormula.every((col) => sqlHay.includes(col));
		}
		return false;
	});

	return {
		entities: matchedEntities,
		calculations: matchedCalcs.slice(0, 8),
	};
};

export const DashboardsView = () => {
	const router = useRouter();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const urlDashId = searchParams.get('id');

	const [dashboards, setDashboards] = useState<DashboardDocument[]>([]);
	const [dashboard, setDashboard] = useState<DashboardDocument | null>(null);
	const [semanticModel, setSemanticModel] = useState<PortableSemanticModel | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState('');
	const [creatingNew, setCreatingNew] = useState(false);
	const [newDashName, setNewDashName] = useState('');
	const [questionInput, setQuestionInput] = useState('');
	const [addingTile, setAddingTile] = useState(false);
	const [refreshingIds, setRefreshingIds] = useState<Set<string>>(() => new Set());
	const [refreshingAll, setRefreshingAll] = useState(false);
	const [inspectedTileId, setInspectedTileId] = useState<string | null>(null);
	const [drawerTab, setDrawerTab] = useState<'derivation' | 'lineage'>('derivation');

	const applyApiResponse = useCallback((payload: DashboardApiResponse) => {
		setDashboards(payload.dashboards);
		setDashboard(payload.dashboard);
		setTitleDraft(payload.dashboard.title);
	}, []);

	const syncUrlId = useCallback(
		(nextId: string) => {
			const params = new URLSearchParams(searchParams.toString());
			params.set('id', nextId);
			router.replace(`${pathname}?${params.toString()}`, { scroll: false });
		},
		[pathname, router, searchParams],
	);

	const fetchDashboardPayload = useCallback(
		async (targetId?: string | null) => {
			const qs = targetId ? `?dashboardId=${encodeURIComponent(targetId)}` : '';
			const [dashRes, modelRes] = await Promise.all([
				fetch(`/api/dashboards${qs}`, { credentials: 'same-origin' }),
				fetch('/api/exploration/semantic-model', { credentials: 'same-origin' }),
			]);
			if (!dashRes.ok) throw new Error(`Failed to load dashboard (${dashRes.status})`);
			const dashData = (await dashRes.json()) as DashboardApiResponse;
			const modelData = modelRes.ok
				? ((await modelRes.json()) as PortableSemanticModel)
				: null;
			return { dashData, modelData };
		},
		[],
	);

	useEffect(() => {
		let cancelled = false;
		void fetchDashboardPayload(urlDashId)
			.then(({ dashData, modelData }) => {
				if (cancelled) return;
				applyApiResponse(dashData);
				if (modelData) setSemanticModel(modelData);
				setError(null);
				setLoading(false);
			})
			.catch((err: unknown) => {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : 'Could not load dashboard');
				setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [applyApiResponse, fetchDashboardPayload, urlDashId]);

	const activeDbName = useMemo(
		() => semanticModel?.entities?.[0]?.database ?? null,
		[semanticModel],
	);

	const handleSelectDashboard = async (targetId: string) => {
		if (dashboard?.id === targetId) return;
		setInspectedTileId(null);
		setEditingTitle(false);
		const found = dashboards.find((d) => d.id === targetId);
		if (found) {
			setDashboard(found);
			setTitleDraft(found.title);
		}
		syncUrlId(targetId);
		const res = await fetch('/api/dashboards', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ activeDashboardId: targetId }),
		});
		if (res.ok) {
			applyApiResponse((await res.json()) as DashboardApiResponse);
		}
	};

	const handleCreateDashboard = async () => {
		const name =
			newDashName.trim() || `Dashboard ${dashboards.length + 1}`;
		setCreatingNew(false);
		setNewDashName('');
		setInspectedTileId(null);
		const res = await fetch('/api/dashboards', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ action: 'create', title: name }),
		});
		if (res.ok) {
			const payload = (await res.json()) as DashboardApiResponse;
			applyApiResponse(payload);
			syncUrlId(payload.dashboard.id);
		}
	};

	const handleDeleteCurrentDashboard = async () => {
		if (!dashboard) return;
		setInspectedTileId(null);
		const res = await fetch(
			`/api/dashboards?dashboardId=${encodeURIComponent(dashboard.id)}&deleteDashboard=true`,
			{ method: 'DELETE', credentials: 'same-origin' },
		);
		if (res.ok) {
			const payload = (await res.json()) as DashboardApiResponse;
			applyApiResponse(payload);
			syncUrlId(payload.dashboard.id);
		}
	};

	const handleSaveTitle = async () => {
		setEditingTitle(false);
		const trimmed = titleDraft.trim();
		if (!dashboard || !trimmed || trimmed === dashboard.title) {
			setTitleDraft(dashboard?.title ?? 'Executive BI Dashboard');
			return;
		}
		const res = await fetch('/api/dashboards', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ dashboardId: dashboard.id, title: trimmed }),
		});
		if (res.ok) {
			applyApiResponse((await res.json()) as DashboardApiResponse);
		}
	};

	const handleAskAndPin = async (promptText?: string, customTitle?: string) => {
		const q = (promptText ?? questionInput).trim();
		if (!q || addingTile) return;
		setAddingTile(true);
		setError(null);
		try {
			const res = await fetch('/api/dashboards/refresh', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({
					dashboardId: dashboard?.id,
					question: q,
					title: customTitle,
					targetDb: activeDbName,
				}),
			});
			const body = (await res.json()) as Partial<DashboardApiResponse> & {
				message?: string;
			};
			if (!res.ok || !body.dashboard || !body.dashboards) {
				throw new Error(body.message || `Query failed (${res.status})`);
			}
			applyApiResponse(body as DashboardApiResponse);
			if (!promptText) setQuestionInput('');
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to run BI query');
		} finally {
			setAddingTile(false);
		}
	};

	const handleRefreshTile = async (tileId: string) => {
		setRefreshingIds((prev) => new Set(prev).add(tileId));
		setError(null);
		try {
			const res = await fetch('/api/dashboards/refresh', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ dashboardId: dashboard?.id, tileId }),
			});
			const body = (await res.json()) as Partial<DashboardApiResponse> & {
				message?: string;
			};
			if (!res.ok || !body.dashboard || !body.dashboards) {
				throw new Error(body.message || `Refresh failed (${res.status})`);
			}
			applyApiResponse(body as DashboardApiResponse);
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to refresh tile');
		} finally {
			setRefreshingIds((prev) => {
				const next = new Set(prev);
				next.delete(tileId);
				return next;
			});
		}
	};

	const handleRefreshAll = async () => {
		if (!dashboard?.tiles.length || refreshingAll) return;
		setRefreshingAll(true);
		for (const tile of dashboard.tiles) {
			await handleRefreshTile(tile.id);
		}
		setRefreshingAll(false);
	};

	const handleToggleWidth = async (tile: DashboardTile) => {
		if (!dashboard) return;
		const nextTiles: DashboardTile[] = dashboard.tiles.map((t) =>
			t.id === tile.id ? { ...t, width: t.width === 'full' ? 'half' : 'full' } : t,
		);
		setDashboard({ ...dashboard, tiles: nextTiles });
		const res = await fetch('/api/dashboards', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ dashboardId: dashboard.id, tiles: nextTiles }),
		});
		if (res.ok) applyApiResponse((await res.json()) as DashboardApiResponse);
	};

	const handleDeleteTile = async (tileId: string) => {
		if (!dashboard) return;
		if (inspectedTileId === tileId) setInspectedTileId(null);
		const res = await fetch(
			`/api/dashboards?dashboardId=${encodeURIComponent(dashboard.id)}&tileId=${encodeURIComponent(tileId)}`,
			{
				method: 'DELETE',
				credentials: 'same-origin',
			},
		);
		if (res.ok) {
			applyApiResponse((await res.json()) as DashboardApiResponse);
		}
	};

	const tiles = useMemo(() => dashboard?.tiles ?? [], [dashboard?.tiles]);
	const kpiTiles = useMemo(
		() =>
			tiles
				.map((t) => ({ tile: t, kpiSpec: extractKpiOnly(t.chartContent) }))
				.filter((x): x is { tile: DashboardTile; kpiSpec: NonNullable<ReturnType<typeof extractKpiOnly>> } =>
					Boolean(x.kpiSpec),
				),
		[tiles],
	);
	const kpiTileIds = useMemo(() => new Set(kpiTiles.map((x) => x.tile.id)), [kpiTiles]);
	const visualTiles = useMemo(
		() => tiles.filter((t) => !kpiTileIds.has(t.id)),
		[kpiTileIds, tiles],
	);

	const inspectedTile = useMemo(
		() => tiles.find((t) => t.id === inspectedTileId) ?? null,
		[inspectedTileId, tiles],
	);
	const inspectedLineage = useMemo(
		() => (inspectedTile ? matchSemanticLineage(inspectedTile, semanticModel) : null),
		[inspectedTile, semanticModel],
	);

	return (
		<div className="flex h-full min-h-0 w-full flex-col overflow-y-auto bg-surface-system">
			{/* Top Executive BI Header */}
			<header className="border-b border-divider bg-surface-default px-6 py-4">
				<div className="mx-auto flex max-w-7xl flex-col gap-3.5">
					{/* Multi-Dashboard Switcher & Creator Strip */}
					<div className="flex flex-wrap items-center gap-2 border-b border-divider pb-3">
						{dashboards.map((d) => {
							const active = d.id === dashboard?.id;
							return (
								<button
									key={d.id}
									type="button"
									onClick={() => void handleSelectDashboard(d.id)}
									className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
										active
											? 'border-action bg-action-selected text-action-text'
											: 'border-divider bg-surface-system text-body hover:bg-surface-header hover:text-heading'
									}`}
								>
									<Icon name={IconName.BiElements} className="h-3.5 w-3.5" />
									<span>{d.title}</span>
									<span className="rounded-full bg-surface-default/80 px-1.5 py-0.2 text-[10px] text-secondary">
										{d.tiles.length}
									</span>
								</button>
							);
						})}

						{creatingNew ? (
							<form
								onSubmit={(e) => {
									e.preventDefault();
									void handleCreateDashboard();
								}}
								className="inline-flex items-center gap-1.5"
							>
								<input
									type="text"
									autoFocus
									value={newDashName}
									onChange={(e) => setNewDashName(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Escape') {
											setCreatingNew(false);
											setNewDashName('');
										}
									}}
									placeholder="Dashboard name…"
									className="h-8 w-44 rounded-lg border border-action bg-surface-default px-2.5 text-xs text-heading outline-none"
								/>
								<button
									type="submit"
									className="h-8 cursor-pointer rounded-lg bg-action px-3 text-xs font-semibold text-on-main hover:bg-action-fill-hover"
								>
									Create
								</button>
								<button
									type="button"
									onClick={() => {
										setCreatingNew(false);
										setNewDashName('');
									}}
									className="h-8 cursor-pointer rounded-lg border border-divider bg-surface-default px-2.5 text-xs text-secondary hover:text-heading"
								>
									Cancel
								</button>
							</form>
						) : (
							<button
								type="button"
								onClick={() => setCreatingNew(true)}
								className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-divider bg-surface-default px-3 py-1.5 text-xs font-semibold text-action-text transition-colors hover:border-action hover:bg-action-light-hover"
							>
								<Icon name={IconName.AddPlusSmall} className="h-3.5 w-3.5" />
								New Dashboard
							</button>
						)}
					</div>

					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex flex-wrap items-center gap-3">
							{editingTitle ? (
								<input
									type="text"
									autoFocus
									value={titleDraft}
									onChange={(e) => setTitleDraft(e.target.value)}
									onBlur={() => void handleSaveTitle()}
									onKeyDown={(e) => {
										if (e.key === 'Enter') void handleSaveTitle();
										if (e.key === 'Escape') {
											setTitleDraft(dashboard?.title ?? 'Executive BI Dashboard');
											setEditingTitle(false);
										}
									}}
									className="rounded-lg border border-action bg-surface-default px-2.5 py-1 text-lg font-bold text-heading outline-none"
								/>
							) : (
								<button
									type="button"
									onClick={() => setEditingTitle(true)}
									title="Click to rename dashboard"
									className="group flex cursor-pointer items-center gap-1.5 text-left text-lg font-bold text-heading hover:text-action-text"
								>
									<span>{dashboard?.title || 'Executive BI Dashboard'}</span>
									<Icon
										name={IconName.Pencil}
										className="h-4 w-4 text-secondary opacity-0 transition-opacity group-hover:opacity-100"
									/>
								</button>
							)}

							{activeDbName && (
								<Link
									href="/exploration"
									className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-surface-system px-3 py-1 font-mono text-xs font-medium text-body no-underline hover:border-secondary hover:text-heading"
								>
									<Icon name={IconName.Database} className="h-3.5 w-3.5 text-action-text" />
									{activeDbName}
									<span className="font-sans text-[11px] text-link">· Semantic Graph ↗</span>
								</Link>
							)}

							{dashboard?.updatedAt && tiles.length > 0 && (
								<span className="text-xs text-secondary">
									Updated {formatDate(dashboard.updatedAt, 'MMM D, HH:mm')}
								</span>
							)}
						</div>

						<div className="flex items-center gap-2">
							{tiles.length > 0 && (
								<button
									type="button"
									disabled={refreshingAll || addingTile}
									onClick={() => void handleRefreshAll()}
									className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-divider bg-surface-default px-3 py-1.5 text-xs font-semibold text-heading hover:bg-surface-header disabled:cursor-not-allowed disabled:opacity-50"
								>
									<Icon name={IconName.Refresh} className="h-4 w-4" />
									{refreshingAll ? 'Refreshing…' : 'Refresh All'}
								</button>
							)}
							<Link
								href="/chat"
								className="inline-flex items-center gap-1.5 rounded-lg border border-divider bg-surface-default px-3 py-1.5 text-xs font-semibold text-heading no-underline hover:bg-surface-header"
							>
								<Icon name={IconName.ChatBubble} className="h-4 w-4" />
								Open Chat
							</Link>
							{dashboards.length > 1 && (
								<button
									type="button"
									title="Delete this dashboard"
									onClick={() => void handleDeleteCurrentDashboard()}
									className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-divider bg-surface-default px-2.5 py-1.5 text-xs font-semibold text-secondary hover:border-error-bg hover:text-error-text"
								>
									<Icon name={IconName.Trash} className="h-4 w-4" />
									Delete Dashboard
								</button>
							)}
						</div>
					</div>

					{/* Quick Ask & Pin Bar */}
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void handleAskAndPin();
						}}
						className="flex flex-wrap items-center gap-2"
					>
						<input
							type="text"
							value={questionInput}
							onChange={(e) => setQuestionInput(e.target.value)}
							disabled={addingTile}
							placeholder="Ask any BI question to run live via ByteGenie & pin as a dashboard tile…"
							aria-label="Ask BI question to pin to dashboard"
							className="h-9 min-w-[260px] flex-1 rounded-lg border border-divider bg-surface-system px-3.5 text-xs text-heading placeholder:text-secondary focus:border-action focus:bg-surface-default focus:outline-none disabled:opacity-60"
						/>
						<button
							type="submit"
							disabled={addingTile || !questionInput.trim()}
							className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-action px-4 text-xs font-semibold text-on-main hover:bg-action-fill-hover disabled:cursor-not-allowed disabled:opacity-50"
						>
							<Icon name={IconName.AddPlusSmall} className="h-4 w-4" />
							{addingTile ? 'Running & Pinning…' : 'Run & Pin Tile'}
						</button>
					</form>

					{/* One-Click Starter BI Templates */}
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="mr-1 text-[11px] font-semibold tracking-wide text-secondary uppercase">
							Quick Add:
						</span>
						{STARTER_BI_PROMPTS.map((tpl) => (
							<button
								key={tpl.id}
								type="button"
								disabled={addingTile}
								onClick={() => void handleAskAndPin(tpl.prompt, tpl.label)}
								className="cursor-pointer rounded-full border border-divider bg-surface-system px-2.5 py-1 text-[11px] font-medium text-body transition-colors hover:border-action hover:bg-action-light-hover hover:text-action-text disabled:cursor-not-allowed disabled:opacity-50"
							>
								+ {tpl.label}
							</button>
						))}
					</div>
				</div>
			</header>

			{/* Main Canvas */}
			<main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 p-6">
				{error && (
					<div className="flex items-center justify-between gap-3 rounded-xl border border-error-bg bg-surface-default px-4 py-3 text-xs text-error-text">
						<span>{error}</span>
						<button
							type="button"
							onClick={() => setError(null)}
							className="cursor-pointer font-semibold underline"
						>
							Dismiss
						</button>
					</div>
				)}

				{loading ? (
					<div className="flex flex-1 items-center justify-center py-20 text-sm text-secondary">
						Loading Executive BI Dashboard…
					</div>
				) : tiles.length === 0 ? (
					<div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-divider bg-surface-default px-6 py-16 text-center">
						<div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-action-light-hover">
							<Icon name={IconName.BiElements} className="h-6 w-6 text-action-text" />
						</div>
						<h2 className="text-base font-bold text-heading">
							No Dashboard Tiles Pinned Yet
						</h2>
						<p className="max-w-lg text-xs leading-relaxed text-secondary">
							Click any <strong>Quick Add</strong> template above, ask a question in the bar
							above, or click <strong>Pin to Dashboard</strong> on any chart or result table in{' '}
							<Link href="/chat" className="text-link underline">
								Chat
							</Link>
							. Every tile retains its governed SQL, KPI formulas, and semantic lineage.
						</p>
					</div>
				) : (
					<>
						{/* Headline KPI Strip (for single-row scalar KPI tiles) */}
						{kpiTiles.length > 0 && (
							<section
								aria-label="Headline KPIs"
								className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3"
							>
								{kpiTiles.map(({ tile, kpiSpec }) => {
									const isRefreshing = refreshingIds.has(tile.id);
									return (
										<div
											key={tile.id}
											className="flex flex-col justify-between rounded-xl border border-divider border-t-[3px] border-t-sky-600 bg-surface-default p-4 shadow-xs"
										>
											<div className="flex items-start justify-between gap-2">
												<div className="min-w-0">
													<h3 className="truncate text-xs font-bold tracking-wide text-secondary uppercase">
														{tile.title}
													</h3>
													{kpiSpec.subtitle && (
														<p className="mt-0.5 truncate text-[11px] text-secondary">
															{kpiSpec.subtitle}
														</p>
													)}
												</div>
												<div className="flex shrink-0 items-center gap-0.5">
													<button
														type="button"
														title="Inspect SQL & semantic lineage"
														aria-label={`Inspect lineage for ${tile.title}`}
														onClick={() => {
															setDrawerTab('derivation');
															setInspectedTileId(tile.id);
														}}
														className="cursor-pointer rounded p-1 text-secondary hover:bg-surface-header hover:text-heading"
													>
														<Icon name={IconName.CodeBracket} className="h-4 w-4" />
													</button>
													<button
														type="button"
														title="Refresh KPI"
														aria-label={`Refresh ${tile.title}`}
														disabled={isRefreshing}
														onClick={() => void handleRefreshTile(tile.id)}
														className="cursor-pointer rounded p-1 text-secondary hover:bg-surface-header hover:text-heading disabled:opacity-40"
													>
														<Icon name={IconName.Refresh} className="h-4 w-4" />
													</button>
													<button
														type="button"
														title="Remove tile"
														aria-label={`Remove ${tile.title}`}
														onClick={() => void handleDeleteTile(tile.id)}
														className="cursor-pointer rounded p-1 text-secondary hover:bg-surface-header hover:text-error-text"
													>
														<Icon name={IconName.Trash} className="h-4 w-4" />
													</button>
												</div>
											</div>

											<div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
												{kpiSpec.kpis.map((k, idx) => (
													<div key={idx} className="min-w-0">
														<div className="truncate text-[11px] text-secondary">
															{k.label}
														</div>
														<div className="truncate text-xl font-bold text-heading">
															{k.value}
														</div>
													</div>
												))}
											</div>
										</div>
									);
								})}
							</section>
						)}

						{/* Chart & Breakdown Tiles Grid */}
						{visualTiles.length > 0 && (
							<section
								aria-label="Dashboard visualizations"
								className="grid grid-cols-12 gap-4"
							>
								{visualTiles.map((tile) => {
									const isFull = tile.width === 'full' || visualTiles.length === 1;
									const isRefreshing = refreshingIds.has(tile.id);
									const parsedTable = tile.sqlResponse
										? parseSqlResponse(tile.sqlResponse)
										: null;

									return (
										<article
											key={tile.id}
											className={`col-span-12 ${
												isFull ? 'lg:col-span-12' : 'lg:col-span-6'
											} flex min-w-0 flex-col rounded-2xl border border-divider bg-surface-default p-4 shadow-xs`}
										>
											<div className="mb-3 flex items-start justify-between gap-2 border-b border-divider pb-2.5">
												<div className="min-w-0">
													<h3 className="truncate text-sm font-bold text-heading">
														{tile.title}
													</h3>
													<p className="truncate text-xs text-secondary">
														{tile.question}
													</p>
												</div>

												<div className="flex shrink-0 items-center gap-1">
													<button
														type="button"
														title="Inspect SQL, KPI formulas & semantic lineage"
														aria-label={`Inspect lineage for ${tile.title}`}
														onClick={() => {
															setDrawerTab('derivation');
															setInspectedTileId(tile.id);
														}}
														className="cursor-pointer rounded-md p-1.5 text-secondary hover:bg-surface-header hover:text-heading"
													>
														<Icon name={IconName.CodeBracket} className="h-4 w-4" />
													</button>
													<button
														type="button"
														title="Refresh tile live"
														aria-label={`Refresh ${tile.title}`}
														disabled={isRefreshing}
														onClick={() => void handleRefreshTile(tile.id)}
														className="cursor-pointer rounded-md p-1.5 text-secondary hover:bg-surface-header hover:text-heading disabled:opacity-40"
													>
														<Icon name={IconName.Refresh} className="h-4 w-4" />
													</button>
													{visualTiles.length > 1 && (
														<button
															type="button"
															title={
																tile.width === 'full'
																	? 'Half width'
																	: 'Full width'
															}
															aria-label={`Resize ${tile.title}`}
															onClick={() => void handleToggleWidth(tile)}
															className="cursor-pointer rounded-md p-1.5 text-secondary hover:bg-surface-header hover:text-heading"
														>
															<Icon
																name={
																	tile.width === 'full'
																		? IconName.CollapseDiagonal
																		: IconName.ExpandDiagonal
																}
																className="h-4 w-4"
															/>
														</button>
													)}
													<button
														type="button"
														title="Remove tile from dashboard"
														aria-label={`Remove ${tile.title}`}
														onClick={() => void handleDeleteTile(tile.id)}
														className="cursor-pointer rounded-md p-1.5 text-secondary hover:bg-surface-header hover:text-error-text"
													>
														<Icon name={IconName.Trash} className="h-4 w-4" />
													</button>
												</div>
											</div>

											<div className="min-w-0 flex-1 overflow-x-auto">
												{tile.chartContent ? (
													<FormattedContent
														content={tile.chartContent}
														className="text-sm"
													/>
												) : parsedTable ? (
													<DynamicTable table={parsedTable} />
												) : (
													<p className="py-6 text-center text-xs text-secondary">
														No result rows returned.
													</p>
												)}
											</div>
										</article>
									);
								})}
							</section>
						)}
					</>
				)}
			</main>

			{/* Slide-Over SQL, KPI Formula & Semantic Lineage Drawer */}
			{inspectedTile && (
				<div
					role="dialog"
					aria-modal="true"
					aria-label={`Lineage for ${inspectedTile.title}`}
					onClick={() => setInspectedTileId(null)}
					className="fixed inset-0 z-50 flex justify-end bg-overlay-popup"
				>
					<div
						onClick={(e) => e.stopPropagation()}
						className="flex h-full w-full max-w-xl flex-col overflow-hidden border-l border-divider bg-surface-default shadow-2xl"
					>
						<div className="flex items-start justify-between gap-3 border-b border-divider px-5 py-4">
							<div className="min-w-0">
								<h2 className="truncate text-base font-bold text-heading">
									{inspectedTile.title}
								</h2>
								<p className="mt-0.5 text-xs text-secondary">
									Query definition, governed KPI formulas &amp; semantic lineage
								</p>
							</div>
							<button
								type="button"
								aria-label="Close lineage drawer"
								onClick={() => setInspectedTileId(null)}
								className="cursor-pointer rounded-lg p-1 text-secondary hover:bg-surface-header hover:text-heading"
							>
								<Icon name={IconName.Close} className="h-5 w-5" />
							</button>
						</div>

						{/* Drawer Tabs */}
						<div className="flex border-b border-divider px-5 text-xs font-semibold">
							<button
								type="button"
								onClick={() => setDrawerTab('derivation')}
								className={`cursor-pointer border-b-2 px-3 py-2.5 transition-colors ${
									drawerTab === 'derivation'
										? 'border-action text-action-text'
										: 'border-transparent text-secondary hover:text-heading'
								}`}
							>
								Query &amp; KPI Formulas
							</button>
							<button
								type="button"
								onClick={() => setDrawerTab('lineage')}
								className={`cursor-pointer border-b-2 px-3 py-2.5 transition-colors ${
									drawerTab === 'lineage'
										? 'border-action text-action-text'
										: 'border-transparent text-secondary hover:text-heading'
								}`}
							>
								Semantic Lineage (
								{(inspectedLineage?.entities.length ?? 0) +
									(inspectedLineage?.calculations.length ?? 0)}
								)
							</button>
						</div>

						<div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5 text-xs">
							{drawerTab === 'derivation' ? (
								<>
									<div>
										<span className="font-bold tracking-wide text-secondary uppercase">
											Business Question
										</span>
										<p className="mt-1 rounded-lg border border-divider bg-surface-system px-3 py-2 text-sm text-heading">
											{inspectedTile.question}
										</p>
									</div>

									{inspectedTile.description && (
										<div>
											<span className="font-bold tracking-wide text-secondary uppercase">
												Interpretation &amp; Summary
											</span>
											<p className="mt-1 leading-relaxed whitespace-pre-wrap text-body">
												{inspectedTile.description}
											</p>
										</div>
									)}

									{inspectedLineage &&
										inspectedLineage.calculations.length > 0 && (
											<div className="flex flex-col gap-2">
												<span className="font-bold tracking-wide text-secondary uppercase">
													Governed Semantic KPIs &amp; Rules (
													{inspectedLineage.calculations.length})
												</span>
												{inspectedLineage.calculations.map((calc) => (
													<div
														key={calc.name}
														className="rounded-xl border border-amber-400/70 bg-amber-50/40 p-3 dark:border-amber-500/40 dark:bg-amber-950/20"
													>
														<div className="mb-1.5 flex items-center justify-between gap-2">
															<span className="font-mono text-xs font-bold text-heading">
																{calc.name}
															</span>
															<span className="rounded bg-amber-200/70 px-1.5 py-0.5 text-[10px] font-bold text-amber-950 uppercase dark:bg-amber-500/30 dark:text-amber-200">
																{calc.kind.replace(/_/g, ' ')}
															</span>
														</div>
														{calc.description && (
															<p className="mb-1.5 text-[11px] text-secondary">
																{calc.description}
															</p>
														)}
														<FormulaBlock
															formula={calc.formula}
															latex={calc.latex}
														/>
													</div>
												))}
											</div>
										)}

									{inspectedTile.assumptions &&
										inspectedTile.assumptions.length > 0 && (
											<div>
												<span className="font-bold tracking-wide text-secondary uppercase">
													Assumptions Applied (
													{inspectedTile.assumptions.length})
												</span>
												<ul className="mt-1.5 list-disc space-y-1 pl-4 text-body">
													{inspectedTile.assumptions.map((a, idx) => (
														<li key={idx}>{a}</li>
													))}
												</ul>
											</div>
										)}

									{inspectedTile.sql && (
										<div>
											<span className="mb-1.5 block font-bold tracking-wide text-secondary uppercase">
												Compiled SQL
											</span>
											<SqlBlock sql={inspectedTile.sql} label="SQL" />
										</div>
									)}
								</>
							) : (
								<>
									<div className="flex items-center justify-between">
										<span className="font-bold tracking-wide text-secondary uppercase">
											Source Entities Referenced (
											{inspectedLineage?.entities.length ?? 0})
										</span>
										<Link
											href="/exploration"
											className="font-semibold text-link underline"
										>
											Open Full Semantic Swimlane ↗
										</Link>
									</div>

									{inspectedLineage && inspectedLineage.entities.length > 0 ? (
										<div className="flex flex-col gap-2.5">
											{inspectedLineage.entities.map((ent) => (
												<div
													key={ent.alias}
													className="flex items-center justify-between gap-3 rounded-xl border border-sky-400/70 bg-surface-system px-3.5 py-2.5"
												>
													<div className="min-w-0">
														<div className="truncate text-xs font-bold text-heading">
															{ent.label}
														</div>
														<div className="truncate font-mono text-[11px] text-secondary">
															{ent.namespace}.{ent.table}
															{ent.key?.length
																? ` · PK: ${ent.key.join(', ')}`
																: ''}
														</div>
													</div>
													<Link
														href={
															ent.term_id
																? `/exploration?semanticId=${encodeURIComponent(ent.term_id)}`
																: `/exploration?dataId=${encodeURIComponent(ent.table_id)}`
														}
														className="shrink-0 rounded-md border border-divider bg-surface-default px-2.5 py-1 text-[11px] font-semibold text-link no-underline hover:bg-surface-header"
													>
														Focus in Graph ↗
													</Link>
												</div>
											))}
										</div>
									) : (
										<p className="rounded-lg border border-divider bg-surface-system p-3 text-secondary">
											Open the Semantic Graph to inspect full entity and metric
											join paths.
										</p>
									)}

									{inspectedTile.thoughts && (
										<div>
											<span className="font-bold tracking-wide text-secondary uppercase">
												Execution Trace
											</span>
											<pre className="mt-1.5 max-h-56 overflow-auto rounded-lg border border-divider bg-surface-system p-3 font-mono text-[11px] whitespace-pre-wrap text-body">
												{inspectedTile.thoughts}
											</pre>
										</div>
									)}
								</>
							)}
						</div>
					</div>
				</div>
			)}
		</div>
	);
};
