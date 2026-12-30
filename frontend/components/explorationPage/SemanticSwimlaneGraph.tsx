// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

'use client';

import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type MouseEvent as ReactMouseEvent,
	type WheelEvent as ReactWheelEvent,
} from 'react';
import { datasources } from '@/api/datasources';
import { FormulaBlock } from '@/common/FormulaBlock';
import { Icon, IconName } from '@/common/icons';
import { InputsSearch } from '@/common/InputsSearch';
import { ExplorationLayer } from '@/enums/exploration';
import type { CalculationDependency } from '@/types/engines';
import { ViewToggle } from './graph/ViewToggle';

export type PortableColumn = {
	name: string;
	label?: string;
	type?: string;
	raw_type?: string;
	role?: string;
	nullable?: boolean;
	is_unique?: boolean;
	description?: string;
	physical_description?: string;
};

export type PortableEntity = {
	table_id: string;
	database_id?: string;
	schema_id?: string;
	term_id?: string | null;
	table_type?: string;
	alias: string;
	label: string;
	description?: string;
	physical_description?: string;
	database: string;
	namespace: string;
	table: string;
	key?: string[];
	columns?: PortableColumn[];
};

export type PortableRelationship = {
	left: string;
	right: string;
	columns?: string[];
	references?: string[];
	cardinality?: string;
	active?: boolean;
	declared?: boolean;
	semantic?: boolean;
	rationale?: string;
};

export type PortableCalculation = {
	name: string;
	kind: string;
	entity?: string | null;
	formula: string;
	latex?: string;
	description?: string;
	scope?: string;
	grain?: string;
	format?: string;
	dependencies?: CalculationDependency[];
};

export type PortableSemanticModel = {
	name: string;
	entities: PortableEntity[];
	relationships: PortableRelationship[];
	calculations: PortableCalculation[];
};

type EdgeFilterMode = 'all' | 'cross_system' | 'selected';

type LayoutSystemLane = {
	id: string;
	label: string;
	left: number;
	right: number;
	width: number;
	height: number;
	entityCount: number;
	calcCount: number;
};

type LayoutNode = {
	id: string;
	kind: 'system' | 'entity' | 'calculation';
	calcKind?: string;
	systemId: string;
	label: string;
	subtitle?: string;
	pkLabel?: string;
	columnCount?: number;
	formula?: string;
	latex?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	col: number;
	subCols: number;
	entity?: PortableEntity;
	calculation?: PortableCalculation;
};

type LayoutEdge = {
	id: string;
	source: string;
	target: string;
	edgeCategory: 'same_system' | 'cross_system' | 'computation';
	label: string;
	cardinality: string;
	declared?: boolean;
	rationale?: string;
	path: string;
	labelX: number;
	labelY: number;
};

type InspectedTarget =
	| { type: 'node'; nodeId: string; highlightColumn?: string }
	| { type: 'edge'; edgeId: string };

const NODE_WIDTH = 224;
const NODE_HEIGHT = 72;
const COMP_WIDTH = 240;
const COMP_HEIGHT = 86;
const SYS_WIDTH = 220;
const SYS_HEIGHT = 44;

const LANE_PAD_X = 40;
const LANE_PAD_TOP = 20;
const LANE_GAP_X = 72;
const COL_GAP_X = 28;
const ROW_GAP_Y = 26;
const SYS_TO_ENT_GAP = 28;
const TIER_GAP_Y = 58;

const SYSTEM_DISPLAY_NAMES: Record<string, string> = {
	dynamics: 'Microsoft Dynamics 365',
	zoho: 'Zoho CRM & Desk',
	hrstop: 'HRStop HRIS',
};

const prettySystemLabel = (raw: string): string => {
	const low = raw.trim().toLowerCase();
	if (SYSTEM_DISPLAY_NAMES[low]) return SYSTEM_DISPLAY_NAMES[low];
	return (
		raw
			.replace(/[_-]+/g, ' ')
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.trim() || 'Data Source'
	);
};

const prettyName = (raw: string): string =>
	raw
		.replace(/[_-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const formatCardinality = (raw?: string): string => {
	const low = (raw ?? '').toLowerCase();
	if (low.includes('many_to_one')) return 'N:1';
	if (low.includes('one_to_many')) return '1:N';
	if (low.includes('one_to_one')) return '1:1';
	if (low.includes('many_to_many')) return 'N:N';
	return raw ?? '';
};

const formatTableTypeBadge = (raw?: string): string => {
	const up = (raw ?? '').toUpperCase();
	if (up.includes('MATERIALIZED')) return 'MAT VIEW';
	if (up.includes('VIEW')) return 'VIEW';
	return 'TABLE';
};

const CompactDropdown = ({
	value,
	options,
	allLabel,
	ariaLabel,
	mono = false,
	onChange,
}: {
	value: string | null;
	options: { value: string; label: string }[];
	allLabel: string;
	ariaLabel: string;
	mono?: boolean;
	onChange: (next: string | null) => void;
}) => {
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return undefined;
		const onDocClick = (ev: MouseEvent) => {
			if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
				setOpen(false);
			}
		};
		document.addEventListener('mousedown', onDocClick);
		return () => document.removeEventListener('mousedown', onDocClick);
	}, [open]);

	const activeLabel = value
		? (options.find((o) => o.value === value)?.label ?? value)
		: allLabel;

	return (
		<div ref={wrapRef} className="relative inline-flex">
			<button
				type="button"
				aria-label={ariaLabel}
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-divider bg-surface-default px-3 text-xs font-medium text-heading hover:bg-surface-header ${
					mono ? 'font-mono' : ''
				}`}
			>
				<span className="truncate">{activeLabel}</span>
				<span className="text-[10px] text-secondary">▼</span>
			</button>
			{open && (
				<div className="absolute top-10 left-0 z-40 min-w-44 rounded-lg border border-divider bg-surface-default py-1 shadow-lg">
					<button
						type="button"
						onClick={() => {
							onChange(null);
							setOpen(false);
						}}
						className={`flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-xs hover:bg-surface-header ${
							!value ? 'font-bold text-heading' : 'text-body'
						}`}
					>
						{allLabel}
					</button>
					{options.map((opt) => (
						<button
							key={opt.value}
							type="button"
							onClick={() => {
								onChange(opt.value);
								setOpen(false);
							}}
							className={`flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-xs hover:bg-surface-header ${
								mono ? 'font-mono' : ''
							} ${value === opt.value ? 'font-bold text-heading' : 'text-body'}`}
						>
							{opt.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
};

const inferSystemKey = (ent: PortableEntity, isDataLayer = false): string => {
	const ns = (ent.namespace || '').trim();
	if (isDataLayer) {
		return ns || ent.database || 'public';
	}
	if (ns && ns.toLowerCase() !== 'public' && ns.toLowerCase() !== 'main') {
		return ns;
	}
	const prefixMatch = /^([a-z0-9]+)_/i.exec(ent.table || ent.alias);
	if (prefixMatch && prefixMatch[1].length >= 3) {
		return prefixMatch[1].toLowerCase();
	}
	return ent.database || ns || 'default';
};

const buildGutterPath = (
	sx: number,
	sy: number,
	tx: number,
	ty: number,
	gutterX: number,
): string => {
	const r = 8;
	const dy = ty - sy;
	const dirY = dy >= 0 ? 1 : -1;
	const dirXOut = gutterX >= sx ? 1 : -1;
	const dirXIn = tx >= gutterX ? 1 : -1;
	const absDy = Math.abs(dy);
	const effR = Math.min(
		r,
		absDy / 2,
		Math.abs(gutterX - sx) / 2,
		Math.abs(tx - gutterX) / 2,
	);
	if (effR < 2) {
		return `M ${sx},${sy} H ${gutterX} V ${ty} H ${tx}`;
	}
	return [
		`M ${sx},${sy}`,
		`H ${gutterX - dirXOut * effR}`,
		`Q ${gutterX},${sy} ${gutterX},${sy + dirY * effR}`,
		`V ${ty - dirY * effR}`,
		`Q ${gutterX},${ty} ${gutterX + dirXIn * effR},${ty}`,
		`H ${tx}`,
	].join(' ');
};

const buildSmoothCubic = (
	sx: number,
	sy: number,
	tx: number,
	ty: number,
	vertical = false,
): string => {
	if (vertical) {
		const midY = (sy + ty) / 2;
		return `M ${sx},${sy} C ${sx},${midY} ${tx},${midY} ${tx},${ty}`;
	}
	const dx = Math.max(48, Math.abs(tx - sx) * 0.42);
	const dir = tx >= sx ? 1 : -1;
	return `M ${sx},${sy} C ${sx + dir * dx},${sy} ${tx - dir * dx},${ty} ${tx},${ty}`;
};

const buildAliasResolver = (entities: PortableEntity[]) => {
	const lookup = new Map<string, string>();
	for (const ent of entities) {
		lookup.set(ent.alias, ent.alias);
		lookup.set(ent.alias.toLowerCase(), ent.alias);
		if (ent.namespace && ent.table) {
			lookup.set(`${ent.namespace}__${ent.table}`.toLowerCase(), ent.alias);
			lookup.set(`${ent.namespace}.${ent.table}`.toLowerCase(), ent.alias);
		}
		if (ent.table && !lookup.has(ent.table.toLowerCase())) {
			lookup.set(ent.table.toLowerCase(), ent.alias);
		}
	}
	return (raw?: string | null): string | undefined => {
		if (!raw) return undefined;
		const trimmed = raw.trim();
		return lookup.get(trimmed) ?? lookup.get(trimmed.toLowerCase());
	};
};

const buildTieredSemanticLayout = (
	model: PortableSemanticModel,
	options: {
		isDataLayer: boolean;
		showCalculations: boolean;
		selectedSchema: string | null;
	},
): {
	lanes: LayoutSystemLane[];
	nodes: LayoutNode[];
	edges: LayoutEdge[];
	totalWidth: number;
	totalHeight: number;
} => {
	const { isDataLayer, showCalculations, selectedSchema } = options;
	const allEntities = model.entities ?? [];
	const hasAnyTerms = allEntities.some((e) => Boolean(e.term_id));
	const entities = allEntities.filter((ent) => {
		if (isDataLayer) {
			if (selectedSchema && (ent.namespace || 'public') !== selectedSchema) {
				return false;
			}
			return true;
		}
		return hasAnyTerms ? Boolean(ent.term_id) : true;
	});
	if (entities.length === 0) {
		return { lanes: [], nodes: [], edges: [], totalWidth: 800, totalHeight: 500 };
	}

	const resolveAlias = buildAliasResolver(entities);
	const entityByAlias = new Map<string, PortableEntity>();
	const systemByAlias = new Map<string, string>();
	const entitiesBySys = new Map<string, PortableEntity[]>();

	for (const ent of entities) {
		entityByAlias.set(ent.alias, ent);
		const sysKey = inferSystemKey(ent, isDataLayer);
		systemByAlias.set(ent.alias, sysKey);
		const bucket = entitiesBySys.get(sysKey) ?? [];
		bucket.push(ent);
		entitiesBySys.set(sysKey, bucket);
	}

	const calcs = !isDataLayer && showCalculations ? (model.calculations ?? []) : [];
	const calcsBySys = new Map<string, { id: string; calc: PortableCalculation; sourceEntities: string[] }[]>();
	const fallbackSys = [...entitiesBySys.keys()][0] ?? 'default';

	calcs.forEach((calc, idx) => {
		const depEntities: string[] = [];
		const directAlias = resolveAlias(calc.entity);
		if (directAlias && entityByAlias.has(directAlias)) {
			depEntities.push(directAlias);
		}
		for (const dep of calc.dependencies ?? []) {
			const depAlias = resolveAlias(dep.entity);
			if (depAlias && entityByAlias.has(depAlias) && !depEntities.includes(depAlias)) {
				depEntities.push(depAlias);
			}
		}
		const primaryAlias = depEntities[0];
		const sysKey = (primaryAlias && systemByAlias.get(primaryAlias)) || fallbackSys;
		const list = calcsBySys.get(sysKey) ?? [];
		list.push({
			id: `calc:${sysKey}:${calc.name}:${idx}`,
			calc,
			sourceEntities: depEntities,
		});
		calcsBySys.set(sysKey, list);
	});

	const orderedSystems = [...entitiesBySys.keys()].sort(
		(a, b) => (entitiesBySys.get(b)?.length ?? 0) - (entitiesBySys.get(a)?.length ?? 0),
	);

	let cursorX = 36;
	const laneDrafts = orderedSystems.map((sysKey) => {
		const ents = entitiesBySys.get(sysKey) ?? [];
		const sysCalcs = calcsBySys.get(sysKey) ?? [];
		const subCols = ents.length > 5 ? 2 : 1;
		const contentWidth = subCols * NODE_WIDTH + (subCols - 1) * COL_GAP_X;
		const compWidth = subCols === 2 ? 2 * COMP_WIDTH + COL_GAP_X : COMP_WIDTH;
		const laneWidth = Math.max(SYS_WIDTH, contentWidth, sysCalcs.length > 0 ? compWidth : 0) + LANE_PAD_X * 2;
		const entRows = Math.max(1, Math.ceil(ents.length / subCols));
		const entitiesBottom =
			LANE_PAD_TOP +
			SYS_HEIGHT +
			SYS_TO_ENT_GAP +
			entRows * NODE_HEIGHT +
			Math.max(0, entRows - 1) * ROW_GAP_Y +
			26;
		const left = cursorX;
		cursorX += laneWidth + LANE_GAP_X;
		return {
			sysKey,
			label: isDataLayer ? `schema: ${sysKey}` : prettySystemLabel(sysKey),
			left,
			right: left + laneWidth,
			width: laneWidth,
			subCols,
			ents,
			sysCalcs,
			entitiesBottom,
		};
	});

	const sharedLaneHeight = Math.max(220, ...laneDrafts.map((l) => l.entitiesBottom));
	const lanes: LayoutSystemLane[] = [];
	const nodes: LayoutNode[] = [];
	const nodeById = new Map<string, LayoutNode>();

	for (const draft of laneDrafts) {
		lanes.push({
			id: `sys:${draft.sysKey}`,
			label: draft.label,
			left: draft.left,
			right: draft.right,
			width: draft.width,
			height: sharedLaneHeight,
			entityCount: draft.ents.length,
			calcCount: draft.sysCalcs.length,
		});

		const dbPrefix =
			isDataLayer && draft.ents[0]?.database ? `${draft.ents[0].database} · ` : '';
		const sysNode: LayoutNode = {
			id: `sys:${draft.sysKey}`,
			kind: 'system',
			systemId: `sys:${draft.sysKey}`,
			label: draft.label,
			subtitle: `${dbPrefix}${draft.ents.length} ${draft.ents.length === 1 ? 'table' : 'tables'}${draft.sysCalcs.length ? ` · ${draft.sysCalcs.length} metrics/rules` : ''}`,
			x: draft.left + (draft.width - SYS_WIDTH) / 2,
			y: LANE_PAD_TOP,
			width: SYS_WIDTH,
			height: SYS_HEIGHT,
			col: 0,
			subCols: 1,
		};
		nodes.push(sysNode);
		nodeById.set(sysNode.id, sysNode);

		const entContentW = draft.subCols * NODE_WIDTH + (draft.subCols - 1) * COL_GAP_X;
		const entStartX = draft.left + (draft.width - entContentW) / 2;
		const entStartY = LANE_PAD_TOP + SYS_HEIGHT + SYS_TO_ENT_GAP;

		draft.ents.forEach((ent, idx) => {
			const col = idx % draft.subCols;
			const row = Math.floor(idx / draft.subCols);
			const x = entStartX + col * (NODE_WIDTH + COL_GAP_X);
			const y = entStartY + row * (NODE_HEIGHT + ROW_GAP_Y);
			const nodeId = `ent:${ent.alias}`;
			const entNode: LayoutNode = {
				id: nodeId,
				kind: 'entity',
				systemId: `sys:${draft.sysKey}`,
				label: isDataLayer ? ent.table : ent.label || prettyName(ent.table),
				subtitle: isDataLayer
					? `${ent.namespace}.${ent.table}`
					: `${ent.namespace}.${ent.table}`,
				pkLabel: ent.key && ent.key.length > 0 ? ent.key.join(', ') : undefined,
				columnCount: ent.columns?.length ?? 0,
				x,
				y,
				width: NODE_WIDTH,
				height: NODE_HEIGHT,
				col,
				subCols: draft.subCols,
				entity: ent,
			};
			nodes.push(entNode);
			nodeById.set(nodeId, entNode);
		});
	}

	// Tier 3: Derived Columns, KPI Measures & Constraints below swimlanes
	const compStartY = sharedLaneHeight + TIER_GAP_Y;
	let maxBottom = sharedLaneHeight + 40;
	const calcEdgesDraft: { calcId: string; sourceAliases: string[] }[] = [];

	for (const draft of laneDrafts) {
		if (draft.sysCalcs.length === 0) continue;
		const compCols = draft.width >= COMP_WIDTH * 2 + COL_GAP_X + 24 ? 2 : 1;
		const compContentW = compCols * COMP_WIDTH + (compCols - 1) * COL_GAP_X;
		const startX = draft.left + (draft.width - compContentW) / 2;

		draft.sysCalcs.forEach((entry, idx) => {
			const col = idx % compCols;
			const row = Math.floor(idx / compCols);
			const x = startX + col * (COMP_WIDTH + COL_GAP_X);
			const y = compStartY + row * (COMP_HEIGHT + ROW_GAP_Y);
			const cNode: LayoutNode = {
				id: entry.id,
				kind: 'calculation',
				calcKind: entry.calc.kind,
				systemId: `sys:${draft.sysKey}`,
				label: prettyName(entry.calc.name),
				subtitle: entry.calc.name,
				formula: entry.calc.formula,
				latex: entry.calc.latex,
				x,
				y,
				width: COMP_WIDTH,
				height: COMP_HEIGHT,
				col,
				subCols: compCols,
				calculation: entry.calc,
			};
			nodes.push(cNode);
			nodeById.set(cNode.id, cNode);
			maxBottom = Math.max(maxBottom, y + COMP_HEIGHT + 40);
			calcEdgesDraft.push({ calcId: entry.id, sourceAliases: entry.sourceEntities });
		});
	}

	const laneById = new Map(lanes.map((l) => [l.id, l]));
	const edges: LayoutEdge[] = [];
	const seenPairs = new Set<string>();
	let leftGutterSeq = 0;
	let rightGutterSeq = 0;

	(model.relationships ?? []).forEach((rel, idx) => {
		const leftAlias = resolveAlias(rel.left) ?? rel.left;
		const rightAlias = resolveAlias(rel.right) ?? rel.right;
		const srcId = `ent:${leftAlias}`;
		const tgtId = `ent:${rightAlias}`;
		const src = nodeById.get(srcId);
		const tgt = nodeById.get(tgtId);
		if (!src || !tgt || srcId === tgtId) return;

		const pairKey = [srcId, tgtId].sort().join('::') + `::${(rel.columns ?? []).join(',')}`;
		if (seenPairs.has(pairKey)) return;
		seenPairs.add(pairKey);

		const card = formatCardinality(rel.cardinality);
		const joinCols =
			rel.columns?.length && rel.references?.length
				? `${rel.columns.join(', ')} = ${rel.references.join(', ')}`
				: '';
		const fullLabel = [joinCols, card ? `(${card})` : ''].filter(Boolean).join(' ');

		const isCross = src.systemId !== tgt.systemId;
		if (isCross) {
			const goingRight = src.x <= tgt.x;
			const sx = goingRight ? src.x + src.width : src.x;
			const sy = src.y + src.height / 2;
			const tx = goingRight ? tgt.x : tgt.x + tgt.width;
			const ty = tgt.y + tgt.height / 2;
			edges.push({
				id: `fk-${idx}-${rel.left}-${rel.right}`,
				source: srcId,
				target: tgtId,
				edgeCategory: 'cross_system',
				label: fullLabel,
				cardinality: card,
				declared: rel.declared,
				rationale: rel.rationale,
				path: buildSmoothCubic(sx, sy, tx, ty, false),
				labelX: (sx + tx) / 2,
				labelY: (sy + ty) / 2,
			});
			return;
		}

		const lane = laneById.get(src.systemId);
		const useLeft = src.col === 0 && (src.subCols === 1 || tgt.col === 0);
		let gutterX: number;
		if (useLeft) {
			const offset = 10 + (leftGutterSeq % 5) * 6;
			leftGutterSeq += 1;
			gutterX = (lane?.left ?? src.x - 36) + Math.max(8, LANE_PAD_X - offset);
		} else {
			const offset = 10 + (rightGutterSeq % 5) * 6;
			rightGutterSeq += 1;
			gutterX = (lane?.right ?? src.x + src.width + 36) - Math.max(8, LANE_PAD_X - offset);
		}
		const sx = useLeft ? src.x : src.x + src.width;
		const sy = src.y + src.height / 2;
		const tx = useLeft ? tgt.x : tgt.x + tgt.width;
		const ty = tgt.y + tgt.height / 2;

		edges.push({
			id: `fk-${idx}-${rel.left}-${rel.right}`,
			source: srcId,
			target: tgtId,
			edgeCategory: 'same_system',
			label: fullLabel,
			cardinality: card,
			declared: rel.declared,
			rationale: rel.rationale,
			path: buildGutterPath(sx, sy, tx, ty, gutterX),
			labelX: gutterX,
			labelY: (sy + ty) / 2,
		});
	});

	calcEdgesDraft.forEach(({ calcId, sourceAliases }) => {
		const tgt = nodeById.get(calcId);
		if (!tgt) return;
		sourceAliases.forEach((alias, dIdx) => {
			const srcId = `ent:${alias}`;
			const src = nodeById.get(srcId);
			if (!src) return;
			const sx = src.x + src.width / 2;
			const sy = src.y + src.height;
			const tx = tgt.x + tgt.width / 2;
			const ty = tgt.y;
			edges.push({
				id: `dep-${calcId}-${alias}-${dIdx}`,
				source: srcId,
				target: calcId,
				edgeCategory: 'computation',
				label: `${src.label} → ${tgt.label}`,
				cardinality: 'derived',
				path: buildSmoothCubic(sx, sy, tx, ty, true),
				labelX: (sx + tx) / 2,
				labelY: (sy + ty) / 2,
			});
		});
	});

	const totalWidth = Math.max(640, cursorX - LANE_GAP_X + 36);
	return { lanes, nodes, edges, totalWidth, totalHeight: maxBottom };
};

export type SemanticSwimlaneGraphProps = {
	layer: ExplorationLayer;
	initialFocusId?: string | null;
	selectedDatabaseId: string | null;
	onSelectedDatabaseIdChange: (next: string | null) => void;
	searchQuery: string;
	onSearchQueryChange: (next: string) => void;
	onToggleLayer: () => void;
};

export const SemanticSwimlaneGraph = ({
	layer,
	initialFocusId,
	selectedDatabaseId,
	onSelectedDatabaseIdChange,
	searchQuery,
	onSearchQueryChange,
	onToggleLayer,
}: SemanticSwimlaneGraphProps) => {
	const isDataLayer = layer === ExplorationLayer.Data;
	const [model, setModel] = useState<PortableSemanticModel | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [databases, setDatabases] = useState<{ id: string; name: string }[]>([]);
	const [selectedSchema, setSelectedSchema] = useState<string | null>(null);

	const [edgeFilter, setEdgeFilter] = useState<EdgeFilterMode>('all');
	const [showCalculations, setShowCalculations] = useState(true);
	const [focusedNodeId, setFocusedNodeId] = useState<string>('');
	const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
	const [hoveredEdgeId, setHoveredEdgeId] = useState<string>('');
	const [inspected, setInspected] = useState<InspectedTarget | null>(null);

	useEffect(() => {
		let cancelled = false;
		void datasources.getDBs().then((res) => {
			if (!cancelled) {
				setDatabases((res.data ?? []).map((db) => ({ id: db.id, name: db.name })));
			}
		});
		return () => {
			cancelled = true;
		};
	}, []);

	const containerRef = useRef<HTMLDivElement>(null);
	const [viewport, setViewport] = useState({ x: 24, y: 20, zoom: 0.85 });
	const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number; moved: boolean }>({
		active: false,
		startX: 0,
		startY: 0,
		origX: 0,
		origY: 0,
		moved: false,
	});

	const handleDatabaseChange = useCallback(
		(next: string | null) => {
			setLoading(true);
			setError(null);
			onSelectedDatabaseIdChange(next);
		},
		[onSelectedDatabaseIdChange],
	);

	useEffect(() => {
		let cancelled = false;
		const qs = selectedDatabaseId ? `?database=${encodeURIComponent(selectedDatabaseId)}` : '';
		void fetch(`/api/exploration/semantic-model${qs}`, { credentials: 'same-origin' })
			.then(async (res) => {
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { detail?: string; message?: string };
					throw new Error(body.detail || body.message || `HTTP ${res.status}`);
				}
				return (await res.json()) as PortableSemanticModel;
			})
			.then((data) => {
				if (!cancelled) {
					setModel(data);
					setError(null);
					if (initialFocusId) {
						const match = data.entities.find(
							(e) => e.term_id === initialFocusId || e.table_id === initialFocusId,
						);
						if (match) {
							setFocusedNodeId(`ent:${match.alias}`);
						}
					}
					setLoading(false);
				}
			})
			.catch((err: unknown) => {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : 'Failed to load semantic model');
					setLoading(false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [initialFocusId, selectedDatabaseId]);

	const availableSchemas = useMemo(() => {
		const set = new Set<string>();
		for (const ent of model?.entities ?? []) {
			set.add(ent.namespace || 'public');
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [model?.entities]);

	const effectiveSchema = useMemo(
		() => (selectedSchema && availableSchemas.includes(selectedSchema) ? selectedSchema : null),
		[availableSchemas, selectedSchema],
	);

	const layout = useMemo(
		() =>
			model
				? buildTieredSemanticLayout(model, {
						isDataLayer,
						showCalculations,
						selectedSchema: isDataLayer ? effectiveSchema : null,
					})
				: { lanes: [], nodes: [], edges: [], totalWidth: 800, totalHeight: 500 },
		[effectiveSchema, isDataLayer, model, showCalculations],
	);

	const resolveAlias = useMemo(
		() => buildAliasResolver(model?.entities ?? []),
		[model?.entities],
	);
	const nodeById = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout.nodes]);
	const edgeById = useMemo(() => new Map(layout.edges.map((e) => [e.id, e])), [layout.edges]);

	const fitToView = useCallback(() => {
		const el = containerRef.current;
		if (!el || layout.nodes.length === 0) return;
		const cw = el.clientWidth;
		const ch = el.clientHeight;
		if (cw <= 0 || ch <= 0) return;
		const zoomX = (cw - 48) / layout.totalWidth;
		const zoom = Math.min(1.05, Math.max(0.42, zoomX));
		const x = Math.max(16, (cw - layout.totalWidth * zoom) / 2);
		setViewport({ x, y: 18, zoom });
	}, [layout.nodes.length, layout.totalWidth]);

	useEffect(() => {
		if (!loading && layout.nodes.length > 0) {
			const id = window.requestAnimationFrame(fitToView);
			return () => window.cancelAnimationFrame(id);
		}
		return undefined;
	}, [isDataLayer, loading, layout.nodes.length, fitToView]);

	// Search query matching (labels, table names, formulas, and column names)
	const trimmedQuery = searchQuery.trim().toLowerCase();
	const searchMatchedIds = useMemo(() => {
		if (!trimmedQuery) return null;
		const set = new Set<string>();
		for (const n of layout.nodes) {
			const colHay = (n.entity?.columns ?? [])
				.map((c) => `${c.name} ${c.label ?? ''}`)
				.join(' ');
			const hay = `${n.label} ${n.subtitle ?? ''} ${n.formula ?? ''} ${colHay}`.toLowerCase();
			if (hay.includes(trimmedQuery)) set.add(n.id);
		}
		return set;
	}, [layout.nodes, trimmedQuery]);

	const connectedNodeIds = useMemo(() => {
		if (!focusedNodeId) return null;
		const target = nodeById.get(focusedNodeId);
		if (!target) return null;
		const set = new Set<string>([focusedNodeId]);
		if (target.kind === 'system') {
			for (const n of layout.nodes) {
				if (n.systemId === focusedNodeId) set.add(n.id);
			}
			for (const e of layout.edges) {
				if (set.has(e.source)) set.add(e.target);
				if (set.has(e.target)) set.add(e.source);
			}
		} else {
			set.add(target.systemId);
			for (const e of layout.edges) {
				if (e.source === focusedNodeId) set.add(e.target);
				if (e.target === focusedNodeId) set.add(e.source);
			}
		}
		return set;
	}, [focusedNodeId, layout.edges, layout.nodes, nodeById]);

	const visibleEdges = useMemo(() => {
		if (focusedNodeId && connectedNodeIds) {
			const target = nodeById.get(focusedNodeId);
			return layout.edges.filter((e) =>
				target?.kind === 'system'
					? connectedNodeIds.has(e.source) && connectedNodeIds.has(e.target)
					: e.source === focusedNodeId || e.target === focusedNodeId,
			);
		}
		if (edgeFilter === 'selected') {
			return layout.edges.filter((e) => e.id === selectedEdgeId);
		}
		if (edgeFilter === 'cross_system') {
			return layout.edges.filter(
				(e) => e.edgeCategory === 'cross_system' || e.id === selectedEdgeId,
			);
		}
		return layout.edges;
	}, [connectedNodeIds, edgeFilter, focusedNodeId, layout.edges, nodeById, selectedEdgeId]);

	const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
		if (e.ctrlKey || e.metaKey) {
			e.preventDefault();
			const factor = e.deltaY < 0 ? 1.08 : 0.92;
			setViewport((prev) => ({
				...prev,
				zoom: Math.min(1.8, Math.max(0.28, prev.zoom * factor)),
			}));
		} else {
			setViewport((prev) => ({
				...prev,
				x: prev.x - e.deltaX,
				y: prev.y - e.deltaY,
			}));
		}
	}, []);

	const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		dragRef.current = {
			active: true,
			startX: e.clientX,
			startY: e.clientY,
			origX: viewport.x,
			origY: viewport.y,
			moved: false,
		};
	};

	const handleMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
		if (!dragRef.current.active) return;
		const dx = e.clientX - dragRef.current.startX;
		const dy = e.clientY - dragRef.current.startY;
		if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
			dragRef.current.moved = true;
		}
		setViewport((prev) => ({
			...prev,
			x: dragRef.current.origX + dx,
			y: dragRef.current.origY + dy,
		}));
	};

	const handleMouseUp = () => {
		dragRef.current.active = false;
	};

	const entityCount = useMemo(
		() => layout.nodes.filter((n) => n.kind === 'entity').length,
		[layout.nodes],
	);
	const totalCatalogTables = model?.entities?.length ?? 0;
	const calcCount = model?.calculations?.length ?? 0;
	const activeLabelEdgeId = hoveredEdgeId || selectedEdgeId;
	const activeLabelEdge = activeLabelEdgeId ? edgeById.get(activeLabelEdgeId) : undefined;

	const inspectedNode =
		inspected?.type === 'node' ? nodeById.get(inspected.nodeId) : undefined;
	const inspectedEdge =
		inspected?.type === 'edge' ? edgeById.get(inspected.edgeId) : undefined;

	const inspectedCalcDependencies = useMemo<CalculationDependency[]>(() => {
		const calc = inspectedNode?.calculation;
		if (!calc || !model) return [];
		const merged = new Map<string, CalculationDependency>();
		for (const dep of calc.dependencies ?? []) {
			if (dep.name) merged.set(dep.name, dep);
		}
		const homeAlias = resolveAlias(calc.entity);
		const homeEnt = homeAlias
			? model.entities.find((e) => e.alias === homeAlias)
			: undefined;
		if (homeEnt) {
			for (const col of homeEnt.columns ?? []) {
				if (!merged.has(col.name)) {
					merged.set(col.name, {
						entity: homeEnt.alias,
						name: col.name,
						kind: 'column',
					});
				}
			}
		}
		for (const other of model.calculations ?? []) {
			if (other.name && other.name !== calc.name && !merged.has(other.name)) {
				merged.set(other.name, {
					entity: resolveAlias(other.entity) ?? other.entity ?? '',
					name: other.name,
					kind: other.kind || 'metric',
				});
			}
		}
		const colOwners = new Map<string, string[]>();
		for (const ent of model.entities ?? []) {
			for (const col of ent.columns ?? []) {
				const list = colOwners.get(col.name) ?? [];
				list.push(ent.alias);
				colOwners.set(col.name, list);
			}
		}
		for (const [colName, owners] of colOwners.entries()) {
			if (owners.length === 1 && !merged.has(colName)) {
				merged.set(colName, {
					entity: owners[0],
					name: colName,
					kind: 'column',
				});
			}
		}
		return [...merged.values()];
	}, [inspectedNode?.calculation, model, resolveAlias]);

	const inspectedNodeConnections = useMemo(() => {
		if (!inspectedNode) return [];
		return layout.edges
			.filter((e) => e.source === inspectedNode.id || e.target === inspectedNode.id)
			.map((e) => {
				const outgoing = e.source === inspectedNode.id;
				const other = nodeById.get(outgoing ? e.target : e.source);
				return {
					id: e.id,
					otherId: other?.id ?? '',
					direction: outgoing ? '→' : '←',
					otherLabel: other?.label ?? (outgoing ? e.target : e.source),
					joinText: e.label || e.rationale || 'related',
					cardinality: e.cardinality,
				};
			});
	}, [inspectedNode, layout.edges, nodeById]);

	const topControlsBar = (
		<div className="z-20 flex flex-wrap items-center justify-between gap-2.5 border-b border-divider bg-surface-default/95 px-4 py-2 text-xs backdrop-blur">
			<div className="flex flex-wrap items-center gap-2">
				<div className="w-[232px]">
					<InputsSearch
						className="h-9!"
						value={searchQuery}
						onChange={onSearchQueryChange}
						placeholder={
							isDataLayer
								? 'Search tables, schemas, columns…'
								: 'Search entities, columns, KPIs…'
						}
						aria-label={
							isDataLayer ? 'Search physical data objects' : 'Search semantic model'
						}
					/>
				</div>
				<ViewToggle layer={layer} onToggle={onToggleLayer} />
				{databases.length === 1 && (
					<span
						title="Connected database"
						className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-divider bg-surface-system px-3 font-mono text-xs font-medium text-heading"
					>
						<Icon name={IconName.Database} className="h-4 w-4 text-secondary" />
						{databases[0].name}
					</span>
				)}
				{databases.length > 1 && (
					<CompactDropdown
						ariaLabel="Filter by database"
						value={selectedDatabaseId}
						allLabel={`All Databases (${databases.length})`}
						options={databases.map((db) => ({ value: db.id, label: db.name }))}
						onChange={handleDatabaseChange}
					/>
				)}
				{isDataLayer && availableSchemas.length > 1 && (
					<CompactDropdown
						ariaLabel="Filter by schema"
						value={effectiveSchema}
						allLabel={`All Schemas (${availableSchemas.length})`}
						options={availableSchemas.map((sc) => ({
							value: sc,
							label: `schema: ${sc}`,
						}))}
						mono
						onChange={setSelectedSchema}
					/>
				)}
			</div>

			{model && totalCatalogTables > 0 && (
				<div className="flex flex-wrap items-center gap-2.5">
					<div className="flex flex-wrap items-center gap-2.5">
						{isDataLayer ? (
							<>
								<span className="inline-flex items-center gap-1.5 text-body">
									<span className="h-3 w-3 rounded border border-teal-600 bg-teal-50 dark:border-teal-400 dark:bg-teal-950/60" />
									Schemas ({layout.lanes.length})
								</span>
								<span className="inline-flex items-center gap-1.5 text-body">
									<span className="h-3 w-3 rounded border border-emerald-500 bg-emerald-50 dark:border-emerald-400 dark:bg-emerald-950/60" />
									Tables ({entityCount})
								</span>
							</>
						) : (
							<>
								<span className="inline-flex items-center gap-1.5 text-body">
									<span className="h-3 w-3 rounded border border-indigo-600 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-950/60" />
									Systems ({layout.lanes.length})
								</span>
								<span className="inline-flex items-center gap-1.5 text-body">
									<span className="h-3 w-3 rounded border border-sky-500 bg-sky-50 dark:border-sky-400 dark:bg-sky-950/60" />
									Entities ({entityCount})
								</span>
								{calcCount > 0 && (
									<button
										type="button"
										onClick={() => setShowCalculations((v) => !v)}
										className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
											showCalculations
												? 'border-amber-500/70 bg-amber-50 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200'
												: 'border-divider bg-surface-system text-disabled'
										}`}
										title="Toggle KPI & Constraint cards on the canvas"
									>
										<span className="h-2.5 w-2.5 rounded-sm border border-amber-500 bg-amber-200 dark:bg-amber-500/60" />
										Metrics &amp; Rules ({calcCount})
									</button>
								)}
							</>
						)}
					</div>

					<div
						className="inline-flex rounded-lg border border-divider bg-surface-system p-0.5"
						role="group"
						aria-label="Edge visibility"
					>
						{(
							[
								['cross_system', isDataLayer ? 'Cross-schema' : 'Cross-system'],
								['all', isDataLayer ? 'All FKs & joins' : 'All joins'],
								['selected', 'On click'],
							] as const
						).map(([val, lbl]) => (
							<button
								key={val}
								type="button"
								onClick={() => setEdgeFilter(val)}
								className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
									edgeFilter === val
										? 'bg-surface-default text-heading shadow-xs'
										: 'text-secondary hover:text-heading'
								}`}
							>
								{lbl}
							</button>
						))}
					</div>

					<div className="inline-flex items-center rounded-lg border border-divider bg-surface-default">
						<button
							type="button"
							aria-label="Zoom out"
							onClick={() =>
								setViewport((v) => ({ ...v, zoom: Math.max(0.28, v.zoom * 0.86) }))
							}
							className="cursor-pointer px-2 py-1 font-bold text-body hover:bg-surface-header"
						>
							−
						</button>
						<span className="min-w-11 text-center font-mono text-[11px] text-secondary">
							{Math.round(viewport.zoom * 100)}%
						</span>
						<button
							type="button"
							aria-label="Zoom in"
							onClick={() =>
								setViewport((v) => ({ ...v, zoom: Math.min(1.8, v.zoom * 1.15) }))
							}
							className="cursor-pointer px-2 py-1 font-bold text-body hover:bg-surface-header"
						>
							+
						</button>
						<button
							type="button"
							onClick={fitToView}
							className="cursor-pointer border-l border-divider px-2.5 py-1 text-[11px] font-semibold text-body hover:bg-surface-header"
						>
							Fit
						</button>
					</div>
				</div>
			)}
		</div>
	);

	if (loading) {
		return (
			<div className="flex h-full w-full flex-col overflow-hidden bg-surface-system">
				{topControlsBar}
				<div className="flex flex-1 items-center justify-center text-sm text-secondary">
					Loading governed semantic model…
				</div>
			</div>
		);
	}

	if (error) {
		return (
			<div className="flex h-full w-full flex-col overflow-hidden bg-surface-system">
				{topControlsBar}
				<div className="flex flex-1 items-center justify-center px-6 text-center">
					<div className="rounded-xl border border-error-bg bg-surface-default px-6 py-4 text-sm text-error-text shadow-sm">
						Could not load semantic model: {error}
					</div>
				</div>
			</div>
		);
	}

	if (!model || entityCount === 0) {
		return (
			<div className="flex h-full w-full flex-col overflow-hidden bg-surface-system">
				{topControlsBar}
				<div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
					<p className="text-base font-semibold text-heading">
						{isDataLayer ? 'No Data Objects Found' : 'No Semantic Entities Found'}
					</p>
					<p className="max-w-md text-sm text-secondary">
						{isDataLayer
							? 'Connect and ingest a database under Data Catalog to browse physical schemas and tables.'
							: 'Connect a database or build a ByteGenie semantic model under Settings → Configurations → ByteGenie Semantic Studio.'}
					</p>
					<button
						type="button"
						onClick={onToggleLayer}
						className="cursor-pointer rounded-lg border border-divider bg-surface-default px-4 py-2 text-xs font-semibold text-heading hover:bg-surface-header"
					>
						Switch to {isDataLayer ? 'Semantic Objects' : 'Data Objects'}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="relative flex h-full w-full flex-col overflow-hidden bg-surface-system select-none">
			{topControlsBar}

			{/* Interactive Pan / Zoom Swimlane Canvas */}
			<div
				ref={containerRef}
				onWheel={handleWheel}
				onMouseDown={handleMouseDown}
				onMouseMove={handleMouseMove}
				onMouseUp={handleMouseUp}
				onMouseLeave={handleMouseUp}
				onClick={() => {
					if (!dragRef.current.moved) {
						setFocusedNodeId('');
						setSelectedEdgeId('');
					}
				}}
				className="relative flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
				style={{
					backgroundImage:
						'radial-gradient(circle, rgba(148,163,184,0.32) 1px, transparent 1px)',
					backgroundSize: '18px 18px',
				}}
			>
				<div
					style={{
						transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
						transformOrigin: '0 0',
						width: layout.totalWidth,
						height: layout.totalHeight,
						position: 'relative',
					}}
				>
					{/* System Swimlane Background Containers */}
					{layout.lanes.map((lane) => (
						<div
							key={lane.id}
							style={{
								position: 'absolute',
								left: lane.left,
								top: 0,
								width: lane.width,
								height: lane.height,
							}}
							className="pointer-events-none rounded-2xl border border-dashed border-slate-300 bg-white/55 dark:border-slate-700 dark:bg-slate-900/40"
						/>
					))}

					{/* Routed Orthogonal Gutter & Cross-System SVG Edges */}
					<svg
						width={layout.totalWidth}
						height={layout.totalHeight}
						className="pointer-events-none absolute inset-0 overflow-visible"
					>
						<defs>
							<marker
								id="og-arrow-slate"
								viewBox="0 0 10 10"
								refX="8"
								refY="5"
								markerWidth="6"
								markerHeight="6"
								orient="auto-start-reverse"
							>
								<path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
							</marker>
							<marker
								id="og-arrow-indigo"
								viewBox="0 0 10 10"
								refX="8"
								refY="5"
								markerWidth="6.5"
								markerHeight="6.5"
								orient="auto-start-reverse"
							>
								<path d="M 0 1 L 10 5 L 0 9 z" fill="#4f46e5" />
							</marker>
							<marker
								id="og-arrow-teal"
								viewBox="0 0 10 10"
								refX="8"
								refY="5"
								markerWidth="6.5"
								markerHeight="6.5"
								orient="auto-start-reverse"
							>
								<path d="M 0 1 L 10 5 L 0 9 z" fill="#0d9488" />
							</marker>
							<marker
								id="og-arrow-amber"
								viewBox="0 0 10 10"
								refX="8"
								refY="5"
								markerWidth="6"
								markerHeight="6"
								orient="auto-start-reverse"
							>
								<path d="M 0 1 L 10 5 L 0 9 z" fill="#d97706" />
							</marker>
						</defs>

						{visibleEdges.map((edge) => {
							const isActive =
								edge.id === activeLabelEdgeId ||
								Boolean(focusedNodeId && connectedNodeIds);
							const isCross = edge.edgeCategory === 'cross_system';
							const isComp = edge.edgeCategory === 'computation';

							const stroke = isComp
								? '#d97706'
								: isCross
									? isDataLayer
										? '#0d9488'
										: '#4f46e5'
									: isActive
										? isDataLayer
											? '#0f766e'
											: '#0284c7'
										: '#94a3b8';
							const marker = isComp
								? 'url(#og-arrow-amber)'
								: isCross
									? isDataLayer
										? 'url(#og-arrow-teal)'
										: 'url(#og-arrow-indigo)'
									: 'url(#og-arrow-slate)';
							const strokeWidth =
								edge.id === activeLabelEdgeId
									? 2.6
									: isActive
										? 2
										: isCross
											? 1.75
											: 1.3;
							const opacity =
								edge.id === activeLabelEdgeId || isActive
									? 0.95
									: isComp
										? 0.42
										: isCross
											? 0.75
											: 0.48;

							return (
								<g key={edge.id} className="pointer-events-auto cursor-pointer">
									{/* Wide invisible hit target */}
									<path
										d={edge.path}
										fill="none"
										stroke="transparent"
										strokeWidth={16}
										onMouseEnter={() => setHoveredEdgeId(edge.id)}
										onMouseLeave={() => setHoveredEdgeId('')}
										onClick={(ev) => {
											ev.stopPropagation();
											setSelectedEdgeId((prev) =>
												prev === edge.id ? '' : edge.id,
											);
										}}
										onDoubleClick={(ev) => {
											ev.stopPropagation();
											setInspected({ type: 'edge', edgeId: edge.id });
										}}
									/>
									<path
										d={edge.path}
										fill="none"
										stroke={stroke}
										strokeWidth={strokeWidth}
										strokeDasharray={isComp ? '5 4' : undefined}
										opacity={opacity}
										markerEnd={marker}
										className="pointer-events-none transition-opacity"
									/>
								</g>
							);
						})}
					</svg>

					{/* Active Edge Floating Label */}
					{activeLabelEdge && activeLabelEdge.label && (
						<button
							type="button"
							onClick={(ev) => {
								ev.stopPropagation();
								setInspected({ type: 'edge', edgeId: activeLabelEdge.id });
							}}
							style={{
								position: 'absolute',
								left: activeLabelEdge.labelX,
								top: activeLabelEdge.labelY,
								transform: 'translate(-50%, -50%)',
								zIndex: 30,
							}}
							className="cursor-pointer rounded-md border border-indigo-500 bg-surface-default px-2.5 py-1 font-mono text-[11px] font-semibold whitespace-nowrap text-heading shadow-md"
						>
							{activeLabelEdge.label}
						</button>
					)}

					{/* Tier 1, Tier 2 & Tier 3 Cards */}
					{layout.nodes.map((node) => {
						const isFocused = focusedNodeId === node.id;
						const dimmedByFocus =
							connectedNodeIds !== null && !connectedNodeIds.has(node.id);
						const dimmedBySearch =
							searchMatchedIds !== null && !searchMatchedIds.has(node.id);
						const dimmed = dimmedByFocus || dimmedBySearch;

						if (node.kind === 'system') {
							return (
								<div
									key={node.id}
									style={{
										position: 'absolute',
										left: node.x,
										top: node.y,
										width: node.width,
										height: node.height,
										opacity: dimmed ? 0.3 : 1,
									}}
									onClick={(ev) => {
										ev.stopPropagation();
										if (!dragRef.current.moved) {
											setFocusedNodeId((prev) =>
												prev === node.id ? '' : node.id,
											);
										}
									}}
									className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 px-3 text-center transition-all ${
										isDataLayer
											? isFocused
												? 'border-teal-600 bg-teal-100 ring-2 ring-teal-500/40 dark:border-teal-400 dark:bg-teal-950'
												: 'border-teal-500/85 bg-teal-50/95 hover:border-teal-600 dark:border-teal-400/70 dark:bg-teal-950/80'
											: isFocused
												? 'border-indigo-600 bg-indigo-100 ring-2 ring-indigo-500/40 dark:border-indigo-400 dark:bg-indigo-950'
												: 'border-indigo-500/80 bg-indigo-50/95 hover:border-indigo-600 dark:border-indigo-400/70 dark:bg-indigo-950/80'
									}`}
								>
									<span
										className={`w-full truncate text-xs font-bold ${
											isDataLayer
												? 'font-mono text-teal-950 dark:text-teal-100'
												: 'text-indigo-950 dark:text-indigo-100'
										}`}
									>
										{node.label}
									</span>
									{node.subtitle && (
										<span
											className={`w-full truncate text-[10px] font-medium ${
												isDataLayer
													? 'text-teal-700/85 dark:text-teal-300/80'
													: 'text-indigo-700/80 dark:text-indigo-300/80'
											}`}
										>
											{node.subtitle}
										</span>
									)}
								</div>
							);
						}

						if (node.kind === 'entity') {
							const typeBadge = formatTableTypeBadge(node.entity?.table_type);
							return (
								<div
									key={node.id}
									style={{
										position: 'absolute',
										left: node.x,
										top: node.y,
										width: node.width,
										height: node.height,
										opacity: dimmed ? 0.25 : 1,
									}}
									onClick={(ev) => {
										ev.stopPropagation();
										if (!dragRef.current.moved) {
											setFocusedNodeId((prev) =>
												prev === node.id ? '' : node.id,
											);
										}
									}}
									onDoubleClick={(ev) => {
										ev.stopPropagation();
										setInspected({ type: 'node', nodeId: node.id });
									}}
									className={`group flex cursor-pointer flex-col justify-between rounded-xl border px-3 py-2 shadow-xs transition-all ${
										isDataLayer
											? isFocused
												? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/40 dark:border-emerald-400 dark:bg-emerald-950/80'
												: 'border-emerald-400/85 bg-surface-default hover:border-emerald-500 dark:border-emerald-500/50'
											: isFocused
												? 'border-sky-600 bg-sky-50 ring-2 ring-sky-500/40 dark:border-sky-400 dark:bg-sky-950/80'
												: 'border-sky-400/80 bg-surface-default hover:border-sky-500 dark:border-sky-500/50'
									}`}
								>
									<div className="flex items-start justify-between gap-1.5">
										<div className="min-w-0">
											<div
												className={`truncate text-xs font-bold text-heading ${
													isDataLayer ? 'font-mono' : ''
												}`}
											>
												{node.label}
											</div>
											<div className="truncate font-mono text-[10.5px] text-secondary">
												{isDataLayer && node.entity
													? `${node.entity.database}.${node.entity.namespace}`
													: node.subtitle}
											</div>
										</div>
										<div className="flex shrink-0 items-center gap-1">
											{isDataLayer && (
												<span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[9px] font-bold tracking-wide text-emerald-900 uppercase dark:bg-emerald-900/50 dark:text-emerald-200">
													{typeBadge}
												</span>
											)}
											<button
												type="button"
												title="Inspect columns & joins"
												aria-label={`Inspect ${node.label}`}
												onClick={(ev) => {
													ev.stopPropagation();
													setInspected({ type: 'node', nodeId: node.id });
												}}
												className="shrink-0 cursor-pointer rounded p-0.5 text-secondary opacity-70 hover:bg-surface-header hover:text-heading group-hover:opacity-100"
											>
												<Icon name={IconName.Info} className="h-3.5 w-3.5" />
											</button>
										</div>
									</div>

									<div className="flex items-center justify-between gap-2 text-[10px] text-secondary">
										<span className="truncate font-mono">
											{node.pkLabel ? `PK: ${node.pkLabel}` : 'Table'}
										</span>
										<span className="shrink-0 rounded bg-surface-system px-1.5 py-0.5 font-semibold">
											{node.columnCount} cols
										</span>
									</div>
								</div>
							);
						}

						// Calculation / KPI / Constraint Card
						return (
							<div
								key={node.id}
								style={{
									position: 'absolute',
									left: node.x,
									top: node.y,
									width: node.width,
									height: node.height,
									opacity: dimmed ? 0.25 : 1,
								}}
								onClick={(ev) => {
									ev.stopPropagation();
									if (!dragRef.current.moved) {
										setFocusedNodeId((prev) =>
											prev === node.id ? '' : node.id,
										);
									}
								}}
								onDoubleClick={(ev) => {
									ev.stopPropagation();
									setInspected({ type: 'node', nodeId: node.id });
								}}
								className={`group flex cursor-pointer flex-col justify-between rounded-xl border px-3 py-2 shadow-xs transition-all ${
									isFocused
										? 'border-amber-600 bg-amber-50 ring-2 ring-amber-500/40 dark:border-amber-400 dark:bg-amber-950/80'
										: 'border-amber-400/90 bg-amber-50/55 hover:border-amber-500 dark:border-amber-500/50 dark:bg-amber-950/30'
								}`}
							>
								<div className="flex items-start justify-between gap-1.5">
									<div className="min-w-0">
										<div className="truncate text-xs font-bold text-heading">
											{node.label}
										</div>
										<span className="inline-block rounded bg-amber-200/70 px-1.5 py-0.2 text-[9.5px] font-bold tracking-wide text-amber-950 uppercase dark:bg-amber-500/25 dark:text-amber-200">
											{(node.calcKind || 'metric').replace(/_/g, ' ')}
										</span>
									</div>
									<button
										type="button"
										title="Inspect formula & lineage"
										aria-label={`Inspect ${node.label}`}
										onClick={(ev) => {
											ev.stopPropagation();
											setInspected({ type: 'node', nodeId: node.id });
										}}
										className="shrink-0 cursor-pointer rounded p-0.5 text-secondary opacity-70 hover:bg-surface-header hover:text-heading group-hover:opacity-100"
									>
										<Icon name={IconName.Info} className="h-3.5 w-3.5" />
									</button>
								</div>

								<div className="min-h-0 overflow-hidden">
									<FormulaBlock
										formula={node.formula || ''}
										latex={node.latex}
										compact
									/>
								</div>
							</div>
						);
					})}
				</div>
			</div>

			{/* Node & Relationship Inspector Modal (with Clickable KaTeX Lineage) */}
			{inspected && (inspectedNode || inspectedEdge) && (
				<div
					role="dialog"
					aria-modal="true"
					onClick={() => setInspected(null)}
					className="fixed inset-0 z-50 flex items-center justify-center bg-overlay-popup p-4"
				>
					<div
						onClick={(ev) => ev.stopPropagation()}
						className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-divider bg-surface-default shadow-xl"
					>
						<div className="flex items-start justify-between gap-3 border-b border-divider px-5 py-4">
							{inspectedNode ? (
								<div className="flex flex-wrap items-center gap-2">
									<h2
										className={`text-base font-bold text-heading ${
											isDataLayer && inspectedNode.kind === 'entity'
												? 'font-mono'
												: ''
										}`}
									>
										{inspectedNode.label}
									</h2>
									<span className="rounded-full border border-divider bg-surface-system px-2.5 py-0.5 text-xs font-semibold text-secondary uppercase">
										{isDataLayer && inspectedNode.kind === 'entity'
											? formatTableTypeBadge(
													inspectedNode.entity?.table_type,
												)
											: (
													inspectedNode.calcKind || inspectedNode.kind
												).replace(/_/g, ' ')}
									</span>
									{inspectedNode.subtitle && (
										<code className="rounded bg-surface-system px-2 py-0.5 font-mono text-xs text-body">
											{inspectedNode.subtitle}
										</code>
									)}
									{isDataLayer &&
										inspectedNode.entity?.database_id &&
										inspectedNode.entity?.schema_id && (
											<a
												href={`/data?focus=${encodeURIComponent(
													`${inspectedNode.entity.database_id}|${inspectedNode.entity.schema_id}|${inspectedNode.entity.table_id}`,
												)}`}
												target="_blank"
												rel="noopener noreferrer"
												className="rounded-md border border-divider bg-surface-system px-2 py-0.5 text-xs font-semibold text-link hover:bg-surface-header"
											>
												Open in Data Catalog ↗
											</a>
										)}
									{!isDataLayer && inspectedNode.entity?.term_id && (
										<a
											href={`/terms?focus=${encodeURIComponent(
												inspectedNode.entity.term_id,
											)}`}
											target="_blank"
											rel="noopener noreferrer"
											className="rounded-md border border-divider bg-surface-system px-2 py-0.5 text-xs font-semibold text-link hover:bg-surface-header"
										>
											View Term ↗
										</a>
									)}
								</div>
							) : (
								<div className="flex flex-wrap items-center gap-2">
									<h2 className="text-base font-bold text-heading">
										{nodeById.get(inspectedEdge!.source)?.label} →{' '}
										{nodeById.get(inspectedEdge!.target)?.label}
									</h2>
									{inspectedEdge!.cardinality && (
										<span className="rounded-full border border-divider bg-surface-system px-2.5 py-0.5 font-mono text-xs font-semibold text-body">
											{inspectedEdge!.cardinality}
										</span>
									)}
								</div>
							)}

							<button
								type="button"
								aria-label="Close inspector"
								onClick={() => setInspected(null)}
								className="cursor-pointer rounded-lg p-1 text-secondary hover:bg-surface-header hover:text-heading"
							>
								<Icon name={IconName.Close} className="h-5 w-5" />
							</button>
						</div>

						<div className="flex flex-col gap-4 overflow-y-auto p-5 text-sm select-text">
							{inspectedNode?.entity &&
								(isDataLayer
									? inspectedNode.entity.physical_description ||
										inspectedNode.entity.description
									: inspectedNode.entity.description) && (
									<p className="text-body">
										{isDataLayer
											? inspectedNode.entity.physical_description ||
												inspectedNode.entity.description
											: inspectedNode.entity.description}
									</p>
								)}
							{inspectedNode?.calculation?.description && (
								<p className="text-body">
									{inspectedNode.calculation.description}
								</p>
							)}

							{inspectedNode?.calculation && (
								<div className="flex flex-col gap-2">
									<div className="flex flex-wrap gap-2 text-xs">
										{inspectedNode.calculation.grain && (
											<span className="rounded border border-divider bg-surface-system px-2 py-0.5 text-body">
												<strong>Grain:</strong>{' '}
												{inspectedNode.calculation.grain}
											</span>
										)}
										{inspectedNode.calculation.scope && (
											<span className="rounded border border-divider bg-surface-system px-2 py-0.5 text-body">
												<strong>Scope:</strong>{' '}
												{inspectedNode.calculation.scope}
											</span>
										)}
									</div>
									<span className="text-xs font-bold tracking-wide text-secondary uppercase">
										Typeset Formula (click any referenced column to inspect)
									</span>
									<FormulaBlock
										formula={inspectedNode.calculation.formula}
										latex={inspectedNode.calculation.latex}
										dependencies={inspectedCalcDependencies}
										onSelectDependency={(dep) => {
											const shortCol = dep.name.split('.').pop() ?? dep.name;
											if (dep.kind && dep.kind !== 'column') {
												const calcTarget = layout.nodes.find(
													(n) =>
														n.kind === 'calculation' &&
														n.calculation?.name === shortCol,
												);
												if (calcTarget) {
													setFocusedNodeId(calcTarget.id);
													setInspected({
														type: 'node',
														nodeId: calcTarget.id,
													});
													return;
												}
											}
											const depAlias =
												resolveAlias(dep.entity) ?? dep.entity;
											const targetEntId = `ent:${depAlias}`;
											if (nodeById.has(targetEntId)) {
												setFocusedNodeId(targetEntId);
												setInspected({
													type: 'node',
													nodeId: targetEntId,
													highlightColumn: shortCol,
												});
											}
										}}
									/>
								</div>
							)}

							{inspectedNode?.entity?.columns &&
								inspectedNode.entity.columns.length > 0 && (
									<div className="flex flex-col gap-1.5">
										<span className="text-xs font-bold tracking-wide text-secondary uppercase">
											Columns ({inspectedNode.entity.columns.length})
										</span>
										<div className="max-h-56 overflow-y-auto rounded-lg border border-divider">
											<table className="w-full border-collapse text-left text-xs">
												<thead className="sticky top-0 bg-surface-header text-secondary">
													<tr>
														<th className="px-3 py-2 font-semibold">
															Column
														</th>
														<th className="px-3 py-2 font-semibold">
															{isDataLayer ? 'SQL Type' : 'Role'}
														</th>
														<th className="px-3 py-2 font-semibold">
															{isDataLayer ? 'Nullable' : 'Type'}
														</th>
														<th className="px-3 py-2 font-semibold">
															Description
														</th>
													</tr>
												</thead>
												<tbody className="divide-y divide-divider">
													{inspectedNode.entity.columns.map((col) => {
														const isHl =
															inspected.type === 'node' &&
															inspected.highlightColumn === col.name;
														const isPk =
															inspectedNode.entity?.key?.includes(
																col.name,
															) ?? false;
														return (
															<tr
																key={col.name}
																ref={(el) => {
																	if (isHl && el) {
																		el.scrollIntoView({
																			block: 'nearest',
																		});
																	}
																}}
																className={
																	isHl
																		? 'bg-action-selected/50 font-semibold'
																		: 'bg-surface-default'
																}
															>
																<td className="px-3 py-1.5 font-mono text-heading">
																	{col.name}
																	{isPk && (
																		<span className="ml-1.5 rounded bg-surface-system px-1 py-0.2 text-[9.5px] font-bold text-secondary">
																			PK
																		</span>
																	)}
																</td>
																<td className="px-3 py-1.5 font-mono text-secondary">
																	{isDataLayer
																		? col.raw_type ||
																			col.type ||
																			'—'
																		: col.role || '—'}
																</td>
																<td className="px-3 py-1.5 font-mono text-secondary">
																	{isDataLayer
																		? col.nullable === false
																			? 'NOT NULL'
																			: 'NULL'
																		: col.type || '—'}
																</td>
																<td className="px-3 py-1.5 text-body">
																	{(isDataLayer
																		? col.physical_description ||
																			col.description
																		: col.description) || '—'}
																</td>
															</tr>
														);
													})}
												</tbody>
											</table>
										</div>
									</div>
								)}

							{inspectedNode && inspectedNodeConnections.length > 0 && (
								<div className="flex flex-col gap-1.5">
									<span className="text-xs font-bold tracking-wide text-secondary uppercase">
										Connected Joins &amp; Lineage (
										{inspectedNodeConnections.length})
									</span>
									<div className="max-h-48 overflow-y-auto rounded-lg border border-divider">
										<table className="w-full border-collapse text-left text-xs">
											<thead className="sticky top-0 bg-surface-header text-secondary">
												<tr>
													<th className="px-3 py-2 font-semibold">
														Related Node
													</th>
													<th className="px-3 py-2 font-semibold">
														Join / Lineage
													</th>
													<th className="px-3 py-2 font-semibold">
														Cardinality
													</th>
												</tr>
											</thead>
											<tbody className="divide-y divide-divider">
												{inspectedNodeConnections.map((conn) => (
													<tr
														key={conn.id}
														onClick={() => {
															if (conn.otherId) {
																setFocusedNodeId(conn.otherId);
																setInspected({
																	type: 'node',
																	nodeId: conn.otherId,
																});
															}
														}}
														className="cursor-pointer bg-surface-default hover:bg-surface-header"
													>
														<td className="px-3 py-1.5 font-medium text-link">
															{conn.direction} {conn.otherLabel}
														</td>
														<td className="px-3 py-1.5 font-mono text-body">
															{conn.joinText}
														</td>
														<td className="px-3 py-1.5 font-mono text-secondary">
															{conn.cardinality || '—'}
														</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								</div>
							)}

							{inspectedEdge && (
								<div className="flex flex-col gap-3">
									<div>
										<span className="text-xs font-bold tracking-wide text-secondary uppercase">
											Join / Lineage Condition
										</span>
										<code className="mt-1 block rounded-lg border border-divider bg-surface-system px-3 py-2 font-mono text-xs text-heading">
											{inspectedEdge.label || 'Connected entity link'}
										</code>
									</div>
									{inspectedEdge.rationale && (
										<div>
											<span className="text-xs font-bold tracking-wide text-secondary uppercase">
												Provenance
											</span>
											<p className="mt-1 text-xs text-body">
												{inspectedEdge.rationale}
											</p>
										</div>
									)}
								</div>
							)}
						</div>
					</div>
				</div>
			)}
		</div>
	);
};
