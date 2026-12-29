// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

'use client';

import {
	useCallback,
	useRef,
	useState,
	type KeyboardEvent,
	type FormEvent,
	type MouseEvent,
} from 'react';
import { Button } from '@/common/Button';
import { Size, ButtonTheme } from '@/enums/button';
import { Icon, IconName } from '@/common/icons';
import { isImeComposing } from '@/lib/imeComposition';
import type { DatabaseSemanticConfig, Engine } from '@/types/engines';

type ChatInputProps = {
	/** Resolves false when the question was refused, so the text can be restored. */
	onSend: (text: string) => Promise<boolean>;
	onStop: () => void;
	isLoading: boolean;
	databases?: DatabaseSemanticConfig[];
	selectedDb?: string;
	onSelectDb?: (dbName: string) => void;
	engine?: Engine;
	onSelectEngine?: (engine: Engine) => void;
	bytegenieConfigured?: boolean;
};

const PILL_WRAPPER_CLASS =
	'relative inline-flex items-center rounded-full border border-divider bg-surface-system transition-colors hover:border-divider-strong hover:bg-surface-header';
const PILL_SELECT_CLASS =
	'cursor-pointer appearance-none bg-transparent py-1.5 pl-7 pr-7 text-xs font-medium text-heading outline-none disabled:cursor-not-allowed disabled:opacity-50';

export const ChatInput = ({
	onSend,
	onStop,
	isLoading,
	databases = [],
	selectedDb = '',
	onSelectDb,
	bytegenieConfigured = false,
}: ChatInputProps) => {
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	// Track whether the textarea currently has any non-whitespace text so the
	// Send button can be disabled/greyed-out when there's nothing to send.
	// We intentionally keep the textarea uncontrolled (perf + caret behaviour)
	// and only mirror the empty/non-empty flag into React state.
	const [hasText, setHasText] = useState(false);

	const activeDb = databases.find((d) => d.name === selectedDb) ?? databases[0];
	const hasByteGenieModel = Boolean(
		activeDb?.has_bytegenie_model ?? activeDb?.bytegenie_model_id,
	);

	const resetHeight = () => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
	};

	const handleInput = useCallback((e: FormEvent<HTMLTextAreaElement>) => {
		resetHeight();
		setHasText(e.currentTarget.value.trim().length > 0);
	}, []);

	const handleSubmit = useCallback(
		async (e?: FormEvent) => {
			e?.preventDefault();
			const el = textareaRef.current;
			if (!el) return;
			const text = el.value.trim();
			if (!text || isLoading) return;

			// Clear straight away so sending feels immediate, then put the text
			// back if the backend refused it — a rejected question is never added
			// to the transcript, so discarding it would lose it entirely.
			el.value = '';
			el.style.height = 'auto';
			setHasText(false);

			const accepted = await onSend(text);
			if (accepted) return;

			const target = textareaRef.current;
			if (!target || target.value.trim()) return;
			target.value = text;
			resetHeight();
			setHasText(true);
		},
		[onSend, isLoading],
	);

	const handleKeyDown = useCallback(
		(e: KeyboardEvent<HTMLTextAreaElement>) => {
			if (isImeComposing(e)) return;
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				void handleSubmit();
			}
		},
		[handleSubmit],
	);

	const handleStop = useCallback(
		(e: MouseEvent<HTMLButtonElement>) => {
			e.preventDefault();
			onStop();
		},
		[onStop],
	);

	return (
		<form onSubmit={handleSubmit} className="px-4 pb-4 pt-2">
			<div className="mx-auto flex max-w-3xl flex-col rounded-2xl border border-divider bg-surface-default shadow-sm transition-colors focus-within:border-divider-strong focus-within:ring-1 focus-within:ring-divider-strong">
				<textarea
					ref={textareaRef}
					rows={1}
					placeholder="Ask a question about your data…"
					onInput={handleInput}
					onKeyDown={handleKeyDown}
					className="min-h-[44px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm text-body outline-none selection:bg-text-edit placeholder:text-disabled disabled:text-disabled"
				/>

				<div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
					<div className="flex flex-wrap items-center gap-2">
						{databases.length > 0 && onSelectDb && (
							<label className={PILL_WRAPPER_CLASS} title="Connected database">
								<Icon
									name={IconName.Database}
									className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-secondary"
									aria-hidden
								/>
								<select
									aria-label="Database"
									disabled={isLoading}
									className={PILL_SELECT_CLASS}
									value={selectedDb}
									onChange={(e) => onSelectDb(e.target.value)}
								>
									{databases.map((db) => (
										<option key={db.id} value={db.name}>
											{db.name}
										</option>
									))}
								</select>
								<Icon
									name={IconName.ChevronDown}
									className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-secondary"
									aria-hidden
								/>
							</label>
						)}

						{(bytegenieConfigured || hasByteGenieModel) && (
							<span
								className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-surface-system px-3 py-1.5 text-xs font-medium text-heading"
								title="ByteGenie Semantic Engine"
							>
								<Icon
									name={IconName.Lightning}
									className="h-3.5 w-3.5 text-action-text"
									aria-hidden
								/>
								ByteGenie
							</span>
						)}
					</div>

					<div className="ml-auto flex items-center gap-2.5">
						<span className="hidden text-xs text-disabled sm:inline">↵ Send</span>
						{isLoading ? (
							<Button
								key="stop"
								theme={ButtonTheme.Danger}
								size={Size.REGULAR}
								iconOnly
								type="button"
								onClick={handleStop}
								aria-label="Stop generation"
							>
								<Icon name={IconName.Stop} className="h-5 w-5" />
							</Button>
						) : (
							<Button
								key="send"
								theme={ButtonTheme.Primary}
								size={Size.REGULAR}
								iconOnly
								type="submit"
								disabled={!hasText}
								aria-label="Send message"
							>
								<Icon name={IconName.Send} className="h-5 w-5" />
							</Button>
						)}
					</div>
				</div>
			</div>
		</form>
	);
};
