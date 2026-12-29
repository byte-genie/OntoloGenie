// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useId, useState } from 'react';
import type { GraphStep } from '@/types/chat';
import { formatDate } from '@/common/date';
import { Icon, IconName } from '@/common/icons';
import { SqlBlock } from '@/common/SqlBlock';

type ThinkingMessageProps = {
	steps: GraphStep[];
	/**
	 * The validated query the agent is running, shown while it executes.
	 * Replaced in place if execution fails and the query is rebuilt, so a run
	 * that retries doesn't stack up discarded attempts.
	 */
	liveSql?: string | null;
};

const Dot = ({ delay }: { delay: string }) => (
	<span
		className="inline-block h-1.5 w-1.5 rounded-full bg-action"
		style={{
			animation: 'thinking-bounce 1.2s linear infinite',
			animationDelay: delay,
		}}
	/>
);

export const ThinkingMessage = ({ steps, liveSql }: ThinkingMessageProps) => {
	const activeStep = [...steps].reverse().find((s) => s.status === 'active');
	const completedSteps = steps.filter((s) => s.status === 'completed');
	const isByteGenie = steps.some((s) => s.node.startsWith('bytegenie_'));
	const [sqlExpanded, setSqlExpanded] = useState(false);
	const liveSqlPanelId = useId();

	return (
		<div className="flex justify-start">
			<style>
				{`@keyframes thinking-bounce {
					0%, 100% { transform: translateY(0); }
					50% { transform: translateY(-5px); }
				}`}
			</style>

			<div className="w-full max-w-[80%] rounded-2xl bg-surface-header px-4 py-3">
				<div className="mb-2 flex items-center gap-2">
					<div className="flex h-6 w-6 items-center justify-center rounded-md bg-action-light-hover">
						<Icon
							name={IconName.Lightning}
							className="h-4 w-4 text-action-text"
						/>
					</div>
					<span className="text-xs font-semibold text-body">
						{isByteGenie ? 'ByteGenie Semantic Engine' : 'OntoloGenie Semantic Engine'}
					</span>
				</div>

				{completedSteps.length > 0 && (
					<ul className="mb-2 space-y-1.5">
						{completedSteps.map((step, i) => (
							<li
								key={`${step.node}-${i}`}
								className="flex items-start gap-2 text-xs text-secondary"
							>
								<Icon
									name={IconName.Check}
									className="mt-0.5 h-4 w-4 shrink-0 text-action-text"
								/>
								{step.timestamp != null && (
									<time className="shrink-0 font-mono text-[11px] tabular-nums text-disabled">
										{formatDate(step.timestamp, 'HH:mm:ss')}
									</time>
								)}
								<span>
									<span>{step.label}</span>
									{step.thought && (
										<span className="block text-secondary">{step.thought}</span>
									)}
								</span>
							</li>
						))}
					</ul>
				)}

				<div className="flex w-full flex-col items-start gap-2">
					{activeStep && (
						<span className="flex items-start gap-2 text-sm text-heading">
							{activeStep.timestamp != null && (
								<time className="mt-0.5 shrink-0 font-mono text-[11px] tabular-nums text-disabled">
									{formatDate(activeStep.timestamp, 'HH:mm:ss')}
								</time>
							)}
							<span>
								<span>{activeStep.label}</span>
								{activeStep.thought && (
									<span className="block text-xs font-normal text-secondary">
										{activeStep.thought}
									</span>
								)}
							</span>
						</span>
					)}

					{/* Below the active step, not above it: the query is cleared
					    for execution by the step currently showing, so rendering
					    it higher up would read as having happened first. */}
					{liveSql && (
						<section
							aria-label="SQL query"
							className="w-full overflow-hidden rounded-lg border border-divider bg-surface-default text-xs text-secondary"
						>
							<button
								type="button"
								aria-expanded={sqlExpanded}
								aria-controls={liveSqlPanelId}
								onClick={() => setSqlExpanded((v) => !v)}
								className="flex w-full cursor-pointer select-none items-center justify-between gap-2 px-3 py-2 text-left font-medium text-body transition-colors hover:bg-surface-header/60"
							>
								<span>
									{liveSql.trim().toUpperCase().startsWith('PREDICT')
										? 'PQL query'
										: 'SQL query'}
								</span>
								<span
									aria-hidden="true"
									className="font-mono text-sm leading-none text-secondary"
								>
									{sqlExpanded ? '−' : '+'}
								</span>
							</button>
							<div
								hidden={!sqlExpanded}
								id={liveSqlPanelId}
								className="border-t border-divider p-2"
							>
								<div className="max-h-72 overflow-auto">
									<SqlBlock
										sql={liveSql}
										label={
											liveSql.trim().toUpperCase().startsWith('PREDICT')
												? 'PQL'
												: 'SQL'
										}
										className="w-full"
									/>
								</div>
							</div>
						</section>
					)}

					<span className="flex items-end gap-1">
						<Dot delay="0s" />
						<Dot delay="0.2s" />
						<Dot delay="0.4s" />
					</span>
				</div>
			</div>
		</div>
	);
};
