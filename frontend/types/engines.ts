// SPDX-License-Identifier: Apache-2.0

export type Engine = 'native' | 'native_bytegenie' | 'bytegenie' | 'compare';
export type DiscoveryEngine = 'native' | 'bytegenie';

export type DatabaseSemanticConfig = {
	id: string;
	name: string;
	dialect: string | null;
	description: string | null;
	discovery_engine: DiscoveryEngine;
	business_rules: string | null;
	bytegenie_model_id: string | null;
	bytegenie_dataset_id: string | null;
	bytegenie_dataset_version: number | null;
	bytegenie_synced_at: string | null;
	has_native_model?: boolean;
	has_bytegenie_model?: boolean;
};

export type CalculationDependency = {
	entity: string;
	name: string;
	kind: string;
};

export type SemanticCalculation = {
	id: string;
	database_id: string;
	table_id: string | null;
	name: string;
	kind: 'metric' | 'calculated_column' | 'constraint';
	formula: string;
	latex: string;
	description: string;
	scope: string;
	grain: string;
	data_type: string;
	format: string;
	dependencies: CalculationDependency[];
	certified: boolean;
	created?: string | null;
};

export type SemanticJob = {
	id: string;
	database_id: string;
	engine: DiscoveryEngine;
	status: 'queued' | 'running' | 'completed' | 'failed';
	events: string[];
	result?: Record<string, unknown> | null;
	error?: string | null;
	created?: string | null;
};

export type ByteGenieDataset = {
	dataset_id: string;
	versions: number[];
	latest_version?: number | null;
};

export type ByteGenieModelSummary = {
	model_id: string;
	name: string;
	status: string;
	updated_at?: string | null;
};

export type ValidationIssue = {
	level: 'error' | 'warning';
	subject: string;
	message: string;
};

export type ValidationMetricPreview = {
	name: string;
	value: string | null;
	rows: number;
	scope: 'all' | 'sample';
};

export type ValidationCoverage = {
	entity: string;
	rows: number;
	scope: 'all' | 'sample';
};

export type ValidationReport = {
	database: string;
	issues: ValidationIssue[];
	metrics: ValidationMetricPreview[];
	coverage: ValidationCoverage[];
	passed: boolean;
};

export type EngineOptions = {
	enabled: boolean;
	demo_key?: boolean;
	model: boolean;
	query: Engine;
	databases: DatabaseSemanticConfig[];
};

export type EngineSettings = EngineOptions & {
	verification: boolean;
	presentation_guidance?: string;
	default_presentation_guidance?: string;
};
