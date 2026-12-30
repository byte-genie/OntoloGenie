// SPDX-License-Identifier: Apache-2.0
'use client';

import { useCallback, useEffect, useState } from 'react';
import { requests } from '@/api/requests';
import { FormulaBlock } from '@/common/FormulaBlock';
import { SettingsSection } from '@/components/settings/SettingsSection';
import type {
	ByteGenieDataset,
	ByteGenieModelSummary,
	DatabaseSemanticConfig,
	DiscoveryEngine,
	EngineSettings,
	SemanticCalculation,
	SemanticJob,
	ValidationReport,
} from '@/types/engines';

const SETTINGS_PATH = 'engines/settings';
const CONTROL_CLASS =
	'rounded border border-divider bg-surface-default px-3 py-2 text-sm text-heading disabled:opacity-50';
const BUTTON_PRIMARY_CLASS =
	'cursor-pointer rounded border border-divider bg-surface-default px-3 py-2 text-sm font-semibold text-heading transition-colors hover:bg-surface-header disabled:cursor-not-allowed disabled:opacity-50';

export const EnginePanel = () => {
	const [settings, setSettings] = useState<EngineSettings>();
	const [selectedDbName, setSelectedDbName] = useState<string>('');
	const [businessRules, setBusinessRules] = useState<string>('');
	const [presentationGuidance, setPresentationGuidance] = useState<string>('');
	const [datasets, setDatasets] = useState<ByteGenieDataset[]>([]);
	const [bgModels, setBgModels] = useState<ByteGenieModelSummary[]>([]);
	const [existingModelId, setExistingModelId] = useState<string>('');
	const [registeredDatasetId, setRegisteredDatasetId] = useState<string>('');
	const [registeredVersion, setRegisteredVersion] = useState<string>('');

	const [dirtyWorkspace, setDirtyWorkspace] = useState(false);
	const [dirtyDb, setDirtyDb] = useState(false);
	const [busy, setBusy] = useState(false);
	const [statusMsg, setStatusMsg] = useState('');

	const [activeJob, setActiveJob] = useState<SemanticJob | null>(null);
	const [calculations, setCalculations] = useState<SemanticCalculation[]>([]);
	const [validation, setValidation] = useState<ValidationReport | null>(null);
	const [ruleText, setRuleText] = useState('');
	const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);

	const loadDatabaseCalculations = useCallback(async (dbName: string) => {
		if (!dbName) {
			setCalculations([]);
			return;
		}
		const res = await requests.get<SemanticCalculation[]>(
			`engines/databases/${encodeURIComponent(dbName)}/calculations`,
		);
		if (!res.error && Array.isArray(res)) {
			setCalculations(res);
		} else {
			setCalculations([]);
		}
	}, []);

	const refreshSettings = useCallback(
		async (keepSelected?: string) => {
			const data = await requests.get<EngineSettings>(SETTINGS_PATH);
			if (data.error) {
				setStatusMsg('Could not read engine settings.');
				return;
			}
			setSettings(data);
			setPresentationGuidance(
				data.presentation_guidance ?? data.default_presentation_guidance ?? '',
			);
			const chosen =
				keepSelected && data.databases.some((d) => d.name === keepSelected)
					? keepSelected
					: (data.databases[0]?.name ?? '');
			setSelectedDbName(chosen);
			const dbCfg = data.databases.find((d) => d.name === chosen);
			if (dbCfg) {
				setBusinessRules(dbCfg.business_rules ?? '');
				setDirtyDb(false);
				void loadDatabaseCalculations(chosen);
			}
			if (data.enabled) {
				const [dsRes, mdlRes] = await Promise.all([
					requests.get<ByteGenieDataset[]>('engines/bytegenie/datasets'),
					requests.get<ByteGenieModelSummary[]>('engines/bytegenie/models'),
				]);
				if (!dsRes.error && Array.isArray(dsRes)) {
					setDatasets(dsRes);
				}
				if (!mdlRes.error && Array.isArray(mdlRes)) {
					setBgModels(mdlRes);
				}
			}
		},
		[loadDatabaseCalculations],
	);

	useEffect(() => {
		let active = true;
		void (async () => {
			const data = await requests.get<EngineSettings>(SETTINGS_PATH);
			if (!active) return;
			if (data.error) {
				setStatusMsg('Could not read engine settings.');
				return;
			}
			setSettings(data);
			setPresentationGuidance(
				data.presentation_guidance ?? data.default_presentation_guidance ?? '',
			);
			const chosen = data.databases[0]?.name ?? '';
			setSelectedDbName(chosen);
			const dbCfg = data.databases.find((d) => d.name === chosen);
			if (dbCfg) {
				setBusinessRules(dbCfg.business_rules ?? '');
				setDirtyDb(false);
				const calcRes = await requests.get<SemanticCalculation[]>(
					`engines/databases/${encodeURIComponent(chosen)}/calculations`,
				);
				if (active) {
					setCalculations(!calcRes.error && Array.isArray(calcRes) ? calcRes : []);
				}
			}
			if (data.enabled) {
				const [dsRes, mdlRes] = await Promise.all([
					requests.get<ByteGenieDataset[]>('engines/bytegenie/datasets'),
					requests.get<ByteGenieModelSummary[]>('engines/bytegenie/models'),
				]);
				if (active && !dsRes.error && Array.isArray(dsRes)) {
					setDatasets(dsRes);
				}
				if (active && !mdlRes.error && Array.isArray(mdlRes)) {
					setBgModels(mdlRes);
				}
			}
		})();
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		if (!activeJob || (activeJob.status !== 'queued' && activeJob.status !== 'running')) {
			return;
		}
		const timer = setInterval(() => {
			void (async () => {
				const raw = await requests.get<Record<string, unknown>>(
					`engines/jobs/${encodeURIComponent(activeJob.id)}`,
				);
				if (raw.error === true) return;
				const rawJob = raw as Record<string, unknown>;
				const jobRes: SemanticJob = {
					id: String(rawJob.id ?? activeJob.id),
					database_id: String(rawJob.database_id ?? activeJob.database_id),
					engine: (rawJob.engine as DiscoveryEngine) ?? activeJob.engine,
					status:
						typeof rawJob.status === 'string'
							? (rawJob.status as SemanticJob['status'])
							: activeJob.status,
					events: Array.isArray(rawJob.events) ? (rawJob.events as string[]) : [],
					error: typeof rawJob.error === 'string' ? rawJob.error : null,
				};
				setActiveJob(jobRes);
				if (jobRes.status === 'completed') {
					setStatusMsg('Semantic discovery completed.');
					setBusy(false);
					await refreshSettings(selectedDbName);
				} else if (jobRes.status === 'failed') {
					setStatusMsg(jobRes.error || 'Semantic discovery failed.');
					setBusy(false);
				}
			})();
		}, 1500);
		return () => clearInterval(timer);
	}, [activeJob, refreshSettings, selectedDbName]);

	if (!settings) {
		return <span role="status">{statusMsg}</span>;
	}

	const currentDb: DatabaseSemanticConfig | undefined = settings.databases.find(
		(d) => d.name === selectedDbName,
	);

	const handleSelectDb = (name: string) => {
		setSelectedDbName(name);
		setValidation(null);
		setVerifyResult(null);
		setActiveJob(null);
		const found = settings.databases.find((d) => d.name === name);
		if (found) {
			setBusinessRules(found.business_rules ?? '');
			setDirtyDb(false);
			void loadDatabaseCalculations(name);
		}
	};

	const saveWorkspacePreferences = async () => {
		setBusy(true);
		const res = await requests.put<EngineSettings>(SETTINGS_PATH, {
			query: 'bytegenie',
			verification: settings.verification,
			presentation_guidance: presentationGuidance,
		});
		setBusy(false);
		if (res.error) {
			setStatusMsg(res.message || 'Could not save workspace preferences.');
			return;
		}
		setSettings(res);
		setPresentationGuidance(
			res.presentation_guidance ?? res.default_presentation_guidance ?? '',
		);
		setDirtyWorkspace(false);
		setStatusMsg('Workspace chat & presentation preferences saved.');
	};

	const saveDbConfig = async () => {
		if (!selectedDbName) return;
		setBusy(true);
		const res = await requests.put<DatabaseSemanticConfig>(
			`engines/databases/${encodeURIComponent(selectedDbName)}`,
			{
				discovery_engine: 'bytegenie',
				business_rules: businessRules,
			},
		);
		setBusy(false);
		if (res.error) {
			setStatusMsg(res.message || 'Could not save database semantic configuration.');
			return;
		}
		setDirtyDb(false);
		setStatusMsg(`Saved semantic model settings for ${selectedDbName}.`);
		await refreshSettings(selectedDbName);
	};

	const triggerDiscovery = async () => {
		if (!selectedDbName) return;
		setBusy(true);
		setValidation(null);
		setStatusMsg(`Starting ByteGenie semantic discovery on ${selectedDbName}…`);
		const payload: Record<string, unknown> = {
			database: selectedDbName,
			engine: 'bytegenie',
			business_rules: businessRules,
			publish: true,
			async_mode: true,
		};
		if (existingModelId) {
			payload.existing_model_id = existingModelId;
		}
		if (registeredDatasetId) {
			payload.registered_dataset_id = registeredDatasetId;
			if (registeredVersion) {
				payload.registered_version = Number(registeredVersion);
			}
		}
		const res = await requests.post<Record<string, unknown>>('engines/discover', payload);
		if (res.error === true) {
			setBusy(false);
			setStatusMsg(res.message || 'Could not start semantic discovery.');
			return;
		}
		const rawRes = res as Record<string, unknown>;
		setActiveJob({
			id: String(rawRes.job_id ?? ''),
			database_id: currentDb?.id ?? '',
			engine: 'bytegenie',
			status:
				typeof rawRes.status === 'string'
					? (rawRes.status as SemanticJob['status'])
					: 'queued',
			events: [],
		});
	};

	const runSqlValidation = async () => {
		if (!selectedDbName) return;
		setBusy(true);
		setStatusMsg(`Running bounded SQL checks on ${selectedDbName}…`);
		const res = await requests.post<ValidationReport>(
			`engines/databases/${encodeURIComponent(selectedDbName)}/validate`,
			{},
		);
		setBusy(false);
		if (res.error) {
			setStatusMsg(res.message || 'SQL validation failed.');
			return;
		}
		setValidation(res);
		setStatusMsg(
			res.passed
				? `SQL validation passed for ${selectedDbName}.`
				: `SQL validation found issues in ${selectedDbName}.`,
		);
	};

	const publishToByteGenie = async () => {
		if (!selectedDbName) return;
		setBusy(true);
		setStatusMsg(`Publishing ${selectedDbName} semantic model to ByteGenie /v1…`);
		const res = await requests.post<{ graph_stored: boolean }>(
			`engines/databases/${encodeURIComponent(selectedDbName)}/publish`,
			{},
		);
		setBusy(false);
		if (res.error) {
			setStatusMsg(res.message || 'ByteGenie publish failed.');
			return;
		}
		setStatusMsg(`Published ${selectedDbName} semantic model to ByteGenie.`);
		await refreshSettings(selectedDbName);
	};

	const verifyRule = async () => {
		if (!selectedDbName || !ruleText.trim()) return;
		setBusy(true);
		setVerifyResult(null);
		setStatusMsg('Verifying business rule with ByteGenie /v1…');
		const res = await requests.post<{ result: Record<string, unknown> }>('engines/verify', {
			database: selectedDbName,
			rule: ruleText.trim(),
		});
		setBusy(false);
		if (res.error) {
			setStatusMsg(res.message || 'Verification failed.');
			return;
		}
		setVerifyResult(res.result);
		setStatusMsg('Rule verification completed.');
	};

	const selectedRegisteredDataset = datasets.find((d) => d.dataset_id === registeredDatasetId);

	return (
		<SettingsSection
			title="ByteGenie Semantic Studio"
			hint="Build, validate, and verify governed ByteGenie (/v1) semantic models for each connected database."
		>
			<div className="flex flex-col gap-5 text-sm">
				{/* Workspace Verification Settings */}
				<fieldset
					disabled={busy}
					className="flex min-w-0 flex-col gap-3 rounded-lg border border-divider bg-surface-default p-4"
				>
					<legend className="px-1 font-semibold text-heading">
						ByteGenie Workspace Settings
					</legend>
					{!settings.enabled && (
						<p className="text-xs text-secondary">
							Set <code>BYTEGENIE_API_KEY</code> in <code>.env</code> and restart the
							API service to discover and query ByteGenie semantic models.{' '}
							<a
								href="https://www.byte-genie.com/#get-api-key"
								target="_blank"
								rel="noopener noreferrer"
								className="font-semibold text-link underline hover:text-link-hover"
							>
								Get a free ByteGenie API key ↗
							</a>
						</p>
					)}
					{settings.enabled && settings.demo_key && (
						<p className="rounded border border-divider bg-surface-system px-3 py-2 text-xs text-secondary">
							Running with the starter demo key (scoped to{' '}
							<code>dynamics-zoho-hrstop</code>). To discover and publish semantic
							models on your own databases or CSVs, set your own{' '}
							<code>BYTEGENIE_API_KEY</code> in <code>.env</code> —{' '}
							<a
								href="https://www.byte-genie.com/#get-api-key"
								target="_blank"
								rel="noopener noreferrer"
								className="font-semibold text-link underline hover:text-link-hover"
							>
								get a free API key ↗
							</a>
							.
						</p>
					)}
					<div className="flex flex-col gap-1.5 pt-1">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<label
								htmlFor="bg-presentation-guidance"
								className="font-medium text-heading"
							>
								Chart &amp; Presentation Guidance
							</label>
							<div className="flex items-center gap-2 text-xs text-secondary">
								<span>{presentationGuidance.length}/2000</span>
								{settings.default_presentation_guidance &&
									presentationGuidance.trim() !==
										settings.default_presentation_guidance.trim() && (
										<button
											type="button"
											disabled={!settings.enabled}
											onClick={() => {
												const defVal =
													settings.default_presentation_guidance ?? '';
												setPresentationGuidance(defVal);
												setDirtyWorkspace(
													(settings.presentation_guidance ?? '').trim() !==
														defVal.trim(),
												);
											}}
											className="cursor-pointer font-semibold text-link underline hover:text-link-hover disabled:opacity-50"
										>
											Reset to Default
										</button>
									)}
							</div>
						</div>
						<p className="text-xs text-secondary">
							Standing chart preferences sent to ByteGenie <code>/v1/bi/ask</code> for
							Chat and Dashboards. Explicit chart requests inside a user&apos;s chat
							question (e.g. &ldquo;as a line chart&rdquo; or &ldquo;table only&rdquo;)
							automatically override these defaults.
						</p>
						<textarea
							id="bg-presentation-guidance"
							rows={6}
							maxLength={2000}
							disabled={!settings.enabled}
							value={presentationGuidance}
							onChange={(e) => {
								setPresentationGuidance(e.target.value);
								setDirtyWorkspace(true);
							}}
							className={`${CONTROL_CLASS} font-mono text-xs leading-relaxed`}
						/>
					</div>

					<div className="flex flex-wrap items-center justify-between gap-3">
						<label className="flex items-center gap-2 text-body">
							<input
								type="checkbox"
								disabled={!settings.enabled}
								checked={settings.verification}
								onChange={(e) => {
									setSettings({
										...settings,
										verification: e.target.checked,
									});
									setDirtyWorkspace(true);
								}}
							/>
							Enable business rule verification
						</label>
						<button
							type="button"
							className={BUTTON_PRIMARY_CLASS}
							disabled={!dirtyWorkspace}
							onClick={() => void saveWorkspacePreferences()}
						>
							Save Settings
						</button>
					</div>
				</fieldset>

				{/* Per-Database Semantic Studio */}
				{settings.databases.length > 0 && currentDb && (
					<fieldset
						disabled={busy}
						className="flex min-w-0 flex-col gap-4 rounded-lg border border-divider bg-surface-default p-4"
					>
						<legend className="px-1 font-semibold text-heading">
							Per-Database Semantic Model
						</legend>

						<div className="flex flex-wrap items-center justify-between gap-3">
							<label className="flex items-center gap-2 font-medium text-body">
								Catalog Database
								<select
									aria-label="Catalog Database"
									className={CONTROL_CLASS}
									value={selectedDbName}
									onChange={(e) => handleSelectDb(e.target.value)}
								>
									{settings.databases.map((db) => (
										<option key={db.id} value={db.name}>
											{db.name}
										</option>
									))}
								</select>
							</label>
						</div>

						{currentDb.bytegenie_model_id && (
							<div className="flex flex-wrap items-center justify-between gap-2 rounded bg-surface-system px-3 py-2 text-xs text-secondary">
								<span>
									ByteGenie Model ID:{' '}
									<code className="font-mono text-heading">
										{currentDb.bytegenie_model_id}
									</code>
									{currentDb.bytegenie_dataset_id
										? ` · Dataset ${currentDb.bytegenie_dataset_id} (v${currentDb.bytegenie_dataset_version ?? 0})`
										: ''}
								</span>
								<button
									type="button"
									className={BUTTON_PRIMARY_CLASS}
									onClick={() => void publishToByteGenie()}
								>
									Publish to ByteGenie
								</button>
							</div>
						)}

						<label className="flex flex-col gap-1 text-body">
							<span className="font-medium">
								Business Rules & Domain Context (used during ByteGenie discovery)
							</span>
							<textarea
								rows={4}
								className={CONTROL_CLASS}
								placeholder="Describe cross-system join rules, fiscal definitions, or domain invariants…"
								value={businessRules}
								onChange={(e) => {
									setBusinessRules(e.target.value);
									setDirtyDb(true);
								}}
							/>
						</label>

						{(datasets.length > 0 || bgModels.length > 0) && (
								<div className="flex flex-wrap items-center gap-3 text-xs text-secondary">
									{bgModels.length > 0 && (
										<label className="flex items-center gap-2">
											Existing ByteGenie Model
											<select
												className={CONTROL_CLASS}
												value={existingModelId}
												onChange={(e) => setExistingModelId(e.target.value)}
											>
												<option value="">
													Discover new model from dataset
												</option>
												{bgModels.map((m) => (
													<option key={m.model_id} value={m.model_id}>
														{m.name} ({m.model_id})
													</option>
												))}
											</select>
										</label>
									)}
									<label className="flex items-center gap-2">
										Dataset Source
										<select
											className={CONTROL_CLASS}
											value={registeredDatasetId}
											onChange={(e) => {
												setRegisteredDatasetId(e.target.value);
												setRegisteredVersion('');
											}}
										>
											<option value="">
												Export full tables from connected SQL warehouse
											</option>
											{datasets.map((ds) => (
												<option key={ds.dataset_id} value={ds.dataset_id}>
													Registered: {ds.dataset_id}
												</option>
											))}
										</select>
									</label>
									{selectedRegisteredDataset && (
										<label className="flex items-center gap-2">
											Version
											<select
												className={CONTROL_CLASS}
												value={registeredVersion}
												onChange={(e) =>
													setRegisteredVersion(e.target.value)
												}
											>
												{selectedRegisteredDataset.versions.map((v) => (
													<option key={v} value={String(v)}>
														v{v}
													</option>
												))}
											</select>
										</label>
									)}
								</div>
							)}

						<div className="flex flex-wrap items-center gap-3">
							<button
								type="button"
								className={BUTTON_PRIMARY_CLASS}
								disabled={!dirtyDb}
								onClick={() => void saveDbConfig()}
							>
								Save Database Settings
							</button>
							<button
								type="button"
								className={BUTTON_PRIMARY_CLASS}
								disabled={!settings.enabled}
								onClick={() => void triggerDiscovery()}
							>
								Build Semantic Model
							</button>
							<button
								type="button"
								className={BUTTON_PRIMARY_CLASS}
								onClick={() => void runSqlValidation()}
							>
								Validate SQL & Joins
							</button>
						</div>

						{activeJob && (
							<div className="rounded border border-divider bg-surface-system p-3 text-xs">
								<div className="mb-1 flex items-center justify-between font-semibold text-heading">
									<span>
										Discovery Job ({activeJob.engine}) — {activeJob.status}
									</span>
								</div>
								{activeJob.events.length > 0 && (
									<ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-secondary">
										{activeJob.events.map((ev, i) => (
											<li key={i}>{ev}</li>
										))}
									</ul>
								)}
							</div>
						)}

						{settings.verification && currentDb.bytegenie_model_id && (
							<div className="flex flex-col gap-2 border-t border-divider pt-3">
								<span className="font-medium text-heading">
									Verify Business Rule on {selectedDbName}
								</span>
								<div className="flex flex-wrap gap-2">
									<input
										aria-label="Business rule"
										className={`${CONTROL_CLASS} min-w-64 flex-1`}
										placeholder="e.g. Every paid invoice has total_amount >= 0"
										value={ruleText}
										onChange={(e) => setRuleText(e.target.value)}
									/>
									<button
										type="button"
										disabled={!ruleText.trim()}
										className={BUTTON_PRIMARY_CLASS}
										onClick={() => void verifyRule()}
									>
										Verify Rule
									</button>
								</div>
								{verifyResult && (
									<pre className="max-h-56 overflow-auto rounded bg-surface-system p-3 text-xs text-body">
										{JSON.stringify(verifyResult, null, 2)}
									</pre>
								)}
							</div>
						)}

						{validation && (
							<div className="flex flex-col gap-2 rounded border border-divider bg-surface-system p-3 text-xs">
								<div className="flex items-center justify-between">
									<strong className="text-heading">
										SQL Validation Report ·{' '}
										{validation.passed ? 'PASSED' : 'ISSUES FOUND'}
									</strong>
									<span className="text-secondary">
										{validation.coverage.length} table(s) checked
									</span>
								</div>
								{validation.issues.length > 0 && (
									<ul className="space-y-1">
										{validation.issues.map((iss, idx) => (
											<li
												key={idx}
												className={
													iss.level === 'error'
														? 'text-error-text'
														: 'text-secondary'
												}
											>
												[{iss.level.toUpperCase()}] {iss.subject}:{' '}
												{iss.message}
											</li>
										))}
									</ul>
								)}
								{validation.metrics.length > 0 && (
									<div className="flex flex-wrap gap-2 pt-1">
										{validation.metrics.map((m) => (
											<span
												key={m.name}
												className="rounded border border-divider bg-surface-default px-2 py-1 text-body"
											>
												{m.name}: <strong>{m.value ?? 'NULL'}</strong> (
												{m.scope})
											</span>
										))}
									</div>
								)}
							</div>
						)}

						{calculations.length > 0 && (
							<div className="flex flex-col gap-3 border-t border-divider pt-3">
								<strong className="text-heading">
									Calculated Measures & Constraints ({calculations.length})
								</strong>
								<div className="flex max-h-96 flex-col gap-3 overflow-y-auto pr-1">
									{calculations.map((calc) => (
										<div
											key={calc.id}
											className="flex flex-col gap-1.5 rounded border border-divider bg-surface-default p-3"
										>
											<div className="flex items-center justify-between gap-2">
												<span className="font-semibold text-heading">
													{calc.name}
												</span>
												<span className="rounded bg-surface-system px-2 py-0.5 text-xs uppercase text-secondary">
													{calc.kind.replace('_', ' ')}
												</span>
											</div>
											{calc.description && (
												<p className="text-xs text-secondary">
													{calc.description}
												</p>
											)}
											<FormulaBlock
												formula={calc.formula}
												latex={calc.latex}
												dependencies={calc.dependencies}
											/>
										</div>
									))}
								</div>
							</div>
						)}
					</fieldset>
				)}

				{statusMsg && (
					<div role="status" className="text-xs text-secondary">
						{statusMsg}
					</div>
				)}
			</div>
		</SettingsSection>
	);
};
