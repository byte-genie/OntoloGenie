// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { requests } from './requests';
import type { ResponseWithError } from './types';
import type { ModelFormat } from '@/enums/modelInterchange';
import type {
	BiExportOptions,
	ExportCompatibilityResult,
	ImportModelResult,
	PowerBiPublishResult,
} from '@/types/modelInterchange';

export type ImportModelOptions = {
	replace: boolean;
	embed: boolean;
};

export const modelInterchangeApi = {
	/**
	 * Export the scoped model (catalog + semantic layer) in YAML, JSON, or BI .zip format.
	 */
	exportModel: (
		databaseIds: string[],
		format: ModelFormat,
		includeOntology = false,
		biOptions?: BiExportOptions,
	): Promise<ResponseWithError<{ blob: Blob }>> =>
		requests.postBlob('model/export', {
			databases: databaseIds,
			format,
			include_ontology: includeOntology,
			...biOptions,
		}),

	checkCompatibility: (
		databaseIds: string[],
		format: ModelFormat,
		includeOntology = false,
		biOptions?: BiExportOptions,
	): Promise<ResponseWithError<ExportCompatibilityResult>> =>
		requests.post<ExportCompatibilityResult>('model/compatibility', {
			databases: databaseIds,
			format,
			include_ontology: includeOntology,
			...biOptions,
		}),

	publishPowerBi: (
		databaseIds: string[],
		datasetName: string,
		confirm: string,
	): Promise<ResponseWithError<PowerBiPublishResult>> =>
		requests.post<PowerBiPublishResult>('model/publish/powerbi', {
			databases: databaseIds,
			dataset_name: datasetName,
			confirm,
		}),

	/**
	 * Import a native Auto Ontology or Apache Ossie model YAML file, applying it and
	 * optionally refreshing VDB embeddings. The backend detects the format from the file.
	 */
	importModel: (
		file: File,
		{ replace, embed }: ImportModelOptions,
	): Promise<ResponseWithError<ImportModelResult>> => {
		const formData = new FormData();
		formData.append('file', file);
		return requests.postForm<ImportModelResult>('model/import', formData, { replace, embed });
	},
};
