// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

'use client';

import Link from 'next/link';
import { Hint } from '@/common/Hint';
import { Fragment, useId, useMemo, useState, type ReactNode } from 'react';
import type { ChatMessage } from '@/types/chat';
import { Button, CopyButton } from '@/common/Button';
import { ButtonTheme, Size } from '@/enums/button';
import { formatDate } from '@/common/date';
import { parseSqlResponse, type ParsedTable } from '@/lib/parseSqlResponse';
import { SqlBlock } from '@/common/SqlBlock';
import { downloadCsvText, tableToCsv } from '@/components/ResultChart';
import { DynamicTable } from './DynamicTable';
import { FormattedContent } from './FormattedContent';
import { Icon, IconName } from '@/common/icons';

type SingleCellResult = { column: string; value: string };

type QueryResultsSectionProps = {
	sqlResponse: string | undefined;
	parsedTable: ParsedTable | null;
	singleCell: SingleCellResult | null;
	timestamp: ChatMessage['timestamp'];
	className?: string;
};

const exportTable = (table: ParsedTable, timestamp: ChatMessage['timestamp']) => {
	const { filename, csv } = tableToCsv(
		table,
		`query-results-${formatDate(timestamp, 'YYYYMMDD-HHmm')}`,
	);
	downloadCsvText(filename, csv);
};

const QueryResultsSection = ({
	sqlResponse,
	parsedTable,
	singleCell,
	timestamp,
	className,
}: QueryResultsSectionProps) => (
	<div className={className}>
		<div className="mb-1 flex items-center justify-between">
			<span className="text-xs font-semibold text-secondary">Query results</span>
			{parsedTable && (
				<Hint text="Download the Query Results as CSV">
					<Button
						theme={ButtonTheme.Secondary}
						size={Size.SMALL}
						iconPosition="left"
						onClick={() => exportTable(parsedTable, timestamp)}
					>
						<Icon name={IconName.Download} className="h-6 w-6" />
						CSV
					</Button>
				</Hint>
			)}
		</div>
		{!sqlResponse && <p className="text-xs italic text-secondary">null</p>}
		{sqlResponse && singleCell && (
			<div className="rounded-lg border border-divider bg-surface-default px-3 py-2">
				<span className="text-xs text-secondary">{singleCell.column}: </span>
				<span className="text-sm font-semibold text-heading">{singleCell.value}</span>
			</div>
		)}
		{sqlResponse && parsedTable && !singleCell && <DynamicTable table={parsedTable} />}
		{sqlResponse && !parsedTable && (
			<div className="group relative overflow-hidden rounded-lg bg-surface-code">
				<div className="flex items-center justify-between border-b border-divider px-3 py-1.5">
					{/* Dark in both themes, so the light-theme text tokens do not apply here. */}
					<span className="text-xs font-semibold text-disabled">Raw</span>
					<CopyButton className="text-disabled!" text={sqlResponse} />
				</div>
				<pre className="overflow-x-auto p-3 text-xs text-light">
					<code>{sqlResponse}</code>
				</pre>
			</div>
		)}
	</div>
);

type MessageBubbleProps = {
	message: ChatMessage;
	question?: string;
	pairedDetailsMessage?: ChatMessage;
	targetDb?: string | null;
};

/** True when the assistant message embeds a ResultChart fence (illumex Message 2). */
const hasEmbeddedChart = (content: string): boolean =>
	/(^|\n)```(?:chart|chart-carousel)\b/.test(content);

const ERROR_OR_STATUS_RE =
	/^(?:Something went wrong\b|ByteGenie query failed\b|Native query failed\b|SQL can't be constructed\b|(?:Query|Solver) status\s*[—-]|No matching rows\.?$|\*\*Missing inputs:\*\*|\*\*Answer:\*\*)/i;

type StructuredTurn = {
	header: string | null;
	visibleText: string;
	description: string;
	assumptions: string[];
	assumptionsLabel: string;
	sql: string | null;
};

const parseStructuredTurn = (
	rawContent: string,
	externalSql?: string,
	isCompareCard = false,
): StructuredTurn => {
	let working = rawContent.trim();
	let header: string | null = null;

	if (isCompareCard) {
		const headerMatch = /^(\*\*(?:Native|ByteGenie)\s*·\s*[^*\n]+\*\*)\s*(?:\n+|$)/.exec(
			working,
		);
		if (headerMatch) {
			header = headerMatch[1];
			working = working.slice(headerMatch[0].length).trim();
		}
	}

	let extractedSql = externalSql?.trim() || null;
	if (!extractedSql) {
		const sqlFenceMatch = /\n*```sql\s*\n([\s\S]*?)```\s*$/i.exec(working);
		if (sqlFenceMatch) {
			extractedSql = sqlFenceMatch[1].trim() || null;
			working = working.slice(0, sqlFenceMatch.index).trim();
		}
	}

	let assumptions: string[] = [];
	let assumptionsLabel = 'Review assumptions';
	const assumptionMatch =
		/(?:^|\n\n)\*\*Assumptions (applied|considered):\*\*\s*\n([\s\S]*?)$/i.exec(working);
	if (assumptionMatch) {
		assumptionsLabel =
			assumptionMatch[1].toLowerCase() === 'considered'
				? 'Review assumptions considered'
				: 'Review assumptions';
		assumptions = assumptionMatch[2]
			.split('\n')
			.map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
			.filter(Boolean);
		working = working.slice(0, assumptionMatch.index).trim();
	}

	if (!extractedSql) {
		return {
			header,
			visibleText: working,
			description: '',
			assumptions,
			assumptionsLabel,
			sql: null,
		};
	}

	const paragraphs = working
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean);
	const visibleParts: string[] = [];
	const descParts: string[] = [];
	for (const para of paragraphs) {
		if (ERROR_OR_STATUS_RE.test(para)) {
			visibleParts.push(para);
		} else {
			descParts.push(para);
		}
	}

	return {
		header,
		visibleText: visibleParts.join('\n\n'),
		description: descParts.join('\n\n'),
		assumptions,
		assumptionsLabel,
		sql: extractedSql,
	};
};

/** Render inline backtick spans (`identifier`) as styled <code> chips, matching SupersetGenie. */
const InlineBacktickText = ({ text }: { text: string }) => (
	<>
		{text.split(/(`[^`]+`)/g).map((part, idx) =>
			idx % 2 === 1 ? (
				<code
					key={idx}
					className="rounded bg-surface-header px-1 py-0.5 font-mono text-[11px] text-heading"
				>
					{part.slice(1, -1)}
				</code>
			) : (
				<Fragment key={idx}>{part}</Fragment>
			),
		)}
	</>
);

const CollapsibleSection = ({
	title,
	defaultExpanded = false,
	className,
	bodyClassName,
	children,
}: {
	title: string;
	defaultExpanded?: boolean;
	className?: string;
	bodyClassName?: string;
	children: ReactNode;
}) => {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const panelId = useId();
	return (
		<section
			aria-label={title}
			className={`overflow-hidden rounded-lg border border-divider bg-surface-default text-xs text-secondary ${className ?? ''}`}
		>
			<button
				type="button"
				aria-expanded={expanded}
				aria-controls={panelId}
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full cursor-pointer select-none items-center justify-between gap-2 px-3 py-2 text-left font-medium text-body transition-colors hover:bg-surface-header/60"
			>
				<span>{title}</span>
				<span aria-hidden="true" className="font-mono text-sm leading-none text-secondary">
					{expanded ? '−' : '+'}
				</span>
			</button>
			<div
				hidden={!expanded}
				id={panelId}
				className={`border-t border-divider px-3 py-2 text-body ${bodyClassName ?? ''}`}
			>
				{children}
			</div>
		</section>
	);
};

const StructuredTurnDetails = ({ turn }: { turn: StructuredTurn }) => {
	const sqlLabel = turn.sql?.trim().toUpperCase().startsWith('PREDICT') ? 'PQL query' : 'SQL query';
	const hasCollapsibles = Boolean(turn.description || turn.assumptions.length > 0 || turn.sql);
	const headerTitle = turn.header ? turn.header.replace(/^\*\*|\*\*$/g, '') : null;

	if (!headerTitle && !hasCollapsibles) return null;

	return (
		<div className="space-y-1.5">
			{headerTitle && <p className="text-sm font-semibold text-heading">{headerTitle}</p>}
			{hasCollapsibles && (
				<div className="space-y-1.5">
					{turn.description && (
						<CollapsibleSection title="Query description">
							<div className="space-y-1.5 leading-relaxed">
								{turn.description.split(/\n{2,}/).map((para, i) => (
									<p key={i} className="whitespace-pre-wrap">
										<InlineBacktickText text={para} />
									</p>
								))}
							</div>
						</CollapsibleSection>
					)}

					{turn.assumptions.length > 0 && (
						<CollapsibleSection
							title={`${turn.assumptionsLabel} (${turn.assumptions.length})`}
						>
							<ul className="list-disc space-y-1 pl-4">
								{turn.assumptions.map((item, idx) => (
									<li key={idx} className="leading-relaxed">
										<InlineBacktickText text={item} />
									</li>
								))}
							</ul>
						</CollapsibleSection>
					)}

					{turn.sql && (
						<CollapsibleSection title={sqlLabel} bodyClassName="p-2">
							<div className="max-h-72 overflow-auto">
								<SqlBlock
									sql={turn.sql}
									label={sqlLabel === 'PQL query' ? 'PQL' : 'SQL'}
								/>
							</div>
						</CollapsibleSection>
					)}
				</div>
			)}
		</div>
	);
};

export const MessageBubble = ({
	message,
	question,
	pairedDetailsMessage,
	targetDb,
}: MessageBubbleProps) => {
	const isUser = message.role === 'user';
	const [outerDetailsExpanded, setOuterDetailsExpanded] = useState(false);
	const [pinState, setPinState] = useState<'idle' | 'saving' | 'pinned'>('idle');
	const outerDetailsId = useId();
	const parsedTable = useMemo(() => parseSqlResponse(message.sqlResponse), [message.sqlResponse]);

	const singleCellResult = useMemo<SingleCellResult | null>(() => {
		if (!parsedTable) return null;
		if (parsedTable.rows.length !== 1 || parsedTable.columns.length !== 1) return null;
		const [column] = parsedTable.columns;
		return { column, value: parsedTable.rows[0][column] ?? '' };
	}, [parsedTable]);

	// Illumex layout:
	// Message 1 — text + SQL (no table)
	// Message 2 — charts only, OR table only
	const showCharts = !isUser && hasEmbeddedChart(message.content);
	const showSql = !isUser && Boolean(message.sql) && !showCharts;
	const showQueryResults = !isUser && !showCharts && Boolean(message.sqlResponse);
	const showText = Boolean(message.content.trim());
	const thoughtLines = useMemo(
		() =>
			!isUser && message.thoughts
				? message.thoughts
						.split('\n')
						.map((l) => l.trim())
						.filter(Boolean)
				: [],
		[isUser, message.thoughts],
	);
	// Both live and reopened turns carry the same Markdown answer.
	const compared = useMemo(
		() =>
			!isUser && message.content.startsWith('**Native · ')
				? message.content.split(/\n\n---\n\n(?=\*\*ByteGenie · )/)
				: [],
		[isUser, message.content],
	);
	const comparison = compared.length === 2;

	const structuredTurn = useMemo(
		() =>
			!isUser && !comparison && !showCharts
				? parseStructuredTurn(message.content, showSql ? message.sql : undefined, false)
				: null,
		[isUser, comparison, showCharts, message.content, showSql, message.sql],
	);

	const comparedTurns = useMemo(
		() =>
			comparison
				? [
						parseStructuredTurn(compared[0], undefined, true),
						parseStructuredTurn(compared[1], undefined, true),
					]
				: null,
		[comparison, compared],
	);

	const hasDetailsBox =
		!isUser &&
		!showCharts &&
		Boolean(
			thoughtLines.length > 0 ||
				comparedTurns ||
				structuredTurn?.description ||
				(structuredTurn?.assumptions.length ?? 0) > 0 ||
				structuredTurn?.sql,
		);

	const detailsSummaryBadges = useMemo(() => {
		const parts: string[] = [];
		if (comparedTurns) {
			parts.push('Native vs ByteGenie');
		}
		if (thoughtLines.length > 0) {
			parts.push(`${thoughtLines.length} ${thoughtLines.length === 1 ? 'step' : 'steps'}`);
		}
		if (structuredTurn?.description) {
			parts.push('Description');
		}
		if (structuredTurn && structuredTurn.assumptions.length > 0) {
			parts.push(
				`${structuredTurn.assumptions.length} ${
					structuredTurn.assumptions.length === 1 ? 'assumption' : 'assumptions'
				}`,
			);
		}
		if (structuredTurn?.sql) {
			parts.push(
				structuredTurn.sql.trim().toUpperCase().startsWith('PREDICT') ? 'PQL' : 'SQL',
			);
		}
		return parts.join(' · ');
	}, [comparedTurns, thoughtLines.length, structuredTurn]);

	// Pure Message 1 details bubble (no visible notice, no charts, no results table):
	// collapse the entire outer box itself into a compact single-row toggle bar.
	const isStandaloneCollapsibleBox =
		hasDetailsBox && !showQueryResults && !structuredTurn?.visibleText;

	// Stretch assistant bubbles that carry SQL / charts / tables / details to the same width.
	const wideAssistant =
		!isUser && (comparison || showSql || showCharts || showQueryResults || hasDetailsBox);

	const canPinToDashboard = !isUser && (showCharts || showQueryResults);

	const handlePinToDashboard = async () => {
		if (pinState === 'saving') return;
		setPinState('saving');
		const detailsTurn = pairedDetailsMessage
			? parseStructuredTurn(
					pairedDetailsMessage.content,
					pairedDetailsMessage.sql,
					false,
				)
			: structuredTurn;
		const cleanQ = (question || 'Pinned Analysis').trim();
		const shortTitle = cleanQ.replace(/[?.!]+$/, '').slice(0, 72);
		try {
			const res = await fetch('/api/dashboards', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({
					id: message.id,
					title: shortTitle,
					question: cleanQ,
					targetDb: targetDb ?? null,
					width: 'half',
					chartContent: showCharts ? message.content : null,
					sqlResponse: message.sqlResponse ?? null,
					sql: detailsTurn?.sql ?? message.sql ?? null,
					description: detailsTurn?.description ?? null,
					assumptions: detailsTurn?.assumptions ?? [],
					thoughts: pairedDetailsMessage?.thoughts ?? message.thoughts ?? null,
				}),
			});
			if (res.ok) {
				setPinState('pinned');
			} else {
				setPinState('idle');
			}
		} catch {
			setPinState('idle');
		}
	};

	const renderInnerDetails = () => (
		<div className="space-y-1.5">
			{thoughtLines.length > 0 && (
				<CollapsibleSection
					title={`Query progress logs (${thoughtLines.length} ${
						thoughtLines.length === 1 ? 'step' : 'steps'
					})`}
				>
					<ul className="max-h-52 space-y-1 overflow-auto pl-0.5">
						{thoughtLines.map((line, idx) => {
							const match =
								/^\[(\d{4}-\d{2}-\d{2}T[^\]]+|\d{2}:\d{2}:\d{2})\]\s*(.*)$/.exec(
									line,
								);
							const rawStamp = match?.[1];
							const text = match ? match[2] : line;
							const displayStamp = rawStamp
								? /^\d{2}:\d{2}:\d{2}$/.test(rawStamp)
									? rawStamp
									: formatDate(rawStamp, 'HH:mm:ss')
								: null;
							return (
								<li key={idx} className="flex items-start gap-1.5">
									<Icon
										name={IconName.Check}
										className="mt-0.5 h-3.5 w-3.5 shrink-0 text-action-text"
									/>
									{displayStamp && (
										<time className="shrink-0 font-mono text-[11px] tabular-nums text-disabled">
											{displayStamp}
										</time>
									)}
									<span>{text}</span>
								</li>
							);
						})}
					</ul>
				</CollapsibleSection>
			)}

			{comparedTurns ? (
				<div className="grid gap-3 lg:grid-cols-2">
					{comparedTurns.map((ct, idx) => (
						<div
							key={idx}
							className="min-w-0 rounded-xl border border-divider bg-surface-default p-3.5"
						>
							{ct.visibleText && (
								<FormattedContent
									content={ct.visibleText}
									className="mb-2 text-sm"
								/>
							)}
							<StructuredTurnDetails turn={ct} />
						</div>
					))}
				</div>
			) : (
				structuredTurn && <StructuredTurnDetails turn={structuredTurn} />
			)}
		</div>
	);

	if (isStandaloneCollapsibleBox) {
		return (
			<div className="flex justify-start">
				<section
					aria-label="Query details"
					className="w-full max-w-[80%] overflow-hidden rounded-2xl border border-divider bg-surface-header text-heading"
				>
					<button
						type="button"
						aria-expanded={outerDetailsExpanded}
						aria-controls={outerDetailsId}
						onClick={() => setOuterDetailsExpanded((v) => !v)}
						className="flex w-full cursor-pointer select-none items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-default/50"
					>
						<span className="flex min-w-0 items-center gap-2">
							<span className="text-xs font-semibold text-body">Query details</span>
							{detailsSummaryBadges && (
								<span className="truncate text-xs text-secondary">
									{detailsSummaryBadges}
								</span>
							)}
						</span>
						<span className="flex shrink-0 items-center gap-2.5">
							<time className="text-xs text-secondary opacity-70">
								{formatDate(message.timestamp, 'HH:mm')}
							</time>
							<span
								aria-hidden="true"
								className="font-mono text-sm leading-none text-secondary"
							>
								{outerDetailsExpanded ? '−' : '+'}
							</span>
						</span>
					</button>
					<div
						hidden={!outerDetailsExpanded}
						id={outerDetailsId}
						className="border-t border-divider px-4 py-3"
					>
						{renderInnerDetails()}
					</div>
				</section>
			</div>
		);
	}

	return (
		<div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
			<div
				className={`max-w-[80%] rounded-2xl px-4 py-3 ${wideAssistant ? 'w-full' : ''} ${
					isUser ? 'bg-action text-on-main' : 'bg-surface-header text-heading'
				}`}
			>
				{canPinToDashboard && (
					<div className="mb-2 flex items-center justify-end gap-2">
						{pinState === 'pinned' ? (
							<Link
								href="/dashboards"
								className="inline-flex items-center gap-1 rounded-lg border border-divider bg-surface-default px-2.5 py-1 text-xs font-semibold text-action-text no-underline hover:bg-surface-system"
							>
								<Icon name={IconName.Check} className="h-3.5 w-3.5" />
								Pinned · View Dashboard ↗
							</Link>
						) : (
							<button
								type="button"
								disabled={pinState === 'saving'}
								onClick={() => void handlePinToDashboard()}
								className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-divider bg-surface-default px-2.5 py-1 text-xs font-semibold text-heading transition-colors hover:bg-surface-system disabled:opacity-50"
							>
								<Icon name={IconName.BiElements} className="h-3.5 w-3.5 text-action-text" />
								{pinState === 'saving' ? 'Pinning…' : 'Pin to Dashboard'}
							</button>
						)}
					</div>
				)}

				{structuredTurn ? (
					structuredTurn.visibleText && (
						<FormattedContent content={structuredTurn.visibleText} className="text-sm" />
					)
				) : (
					!comparedTurns &&
					showText && <FormattedContent content={message.content} className="text-sm" />
				)}

				{hasDetailsBox && (
					<CollapsibleSection
						title={
							detailsSummaryBadges
								? `Query details · ${detailsSummaryBadges}`
								: 'Query details'
						}
						className={structuredTurn?.visibleText ? 'mt-2.5' : undefined}
					>
						{renderInnerDetails()}
					</CollapsibleSection>
				)}

				{showQueryResults && (
					<QueryResultsSection
						sqlResponse={message.sqlResponse}
						parsedTable={parsedTable}
						singleCell={singleCellResult}
						timestamp={message.timestamp}
						className={
							structuredTurn?.visibleText || hasDetailsBox || (showText && !structuredTurn)
								? 'mt-3'
								: undefined
						}
					/>
				)}

				<time className="mt-1.5 block text-right text-xs opacity-50">
					{formatDate(message.timestamp, 'HH:mm')}
				</time>
			</div>
		</div>
	);
};
