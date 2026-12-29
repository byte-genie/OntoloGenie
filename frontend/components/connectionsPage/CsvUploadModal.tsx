// SPDX-License-Identifier: Apache-2.0
'use client';

import { useState } from 'react';
import { connectionsApi } from '@/api/connections';
import { FileUpload } from '@/common/FileUpload';
import { TextInput } from '@/common/Input';
import { IconName } from '@/common/icons';
import { ModalCreateNewItem } from '@/common/modal';

export type CsvUploadModalProps = {
	open: boolean;
	onClose: () => void;
	onCreated: () => void;
};

const validateCsvFile = (file: File): string | null => {
	if (!/\.csv$/i.test(file.name)) {
		return 'Please select a UTF-8 .csv file.';
	}
	if (file.size > 10_000_000) {
		return 'CSV file must be 10 MB or smaller.';
	}
	return null;
};

export const CsvUploadModal = ({ open, onClose, onCreated }: CsvUploadModalProps) => {
	const [database, setDatabase] = useState('');
	const [tableName, setTableName] = useState('data');
	const [file, setFile] = useState<File | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleFileChange = (next: File | null) => {
		setFile(next);
		setError(null);
		if (next && !database.trim()) {
			const stem = next.name
				.replace(/\.csv$/i, '')
				.replace(/[^A-Za-z0-9_]+/g, '_')
				.replace(/^[^A-Za-z_]+/, '');
			if (stem) {
				setDatabase(stem.slice(0, 63));
				setTableName(stem.slice(0, 63));
			}
		}
	};

	const handleSubmit = async () => {
		if (!file || !database.trim() || submitting) return;
		setSubmitting(true);
		setError(null);
		try {
			const text = await file.text();
			const res = await connectionsApi.createCsv({
				database: database.trim(),
				table_name: tableName.trim() || 'data',
				csv_text: text,
			});
			setSubmitting(false);
			if ('error' in res) {
				setError(res.message ?? 'Failed to upload CSV.');
				return;
			}
			setDatabase('');
			setTableName('data');
			setFile(null);
			onCreated();
		} catch {
			setSubmitting(false);
			setError('Could not read CSV file.');
		}
	};

	return (
		<ModalCreateNewItem
			open={open}
			onClose={() => {
				if (!submitting) onClose();
			}}
			error={error}
			icon={IconName.Upload}
			title="Upload CSV Dataset"
			submitLabel={submitting ? 'Uploading…' : 'Upload & Connect'}
			onSubmit={() => {
				void handleSubmit();
			}}
			canSubmit={Boolean(file && database.trim() && !submitting)}
		>
			<div>
				<label className="mb-1.5 block text-sm font-semibold text-heading">
					Catalog Database Name
				</label>
				<TextInput
					type="text"
					value={database}
					onChange={(e) => setDatabase(e.target.value)}
					placeholder="e.g. customer_orders"
				/>
			</div>
			<div>
				<label className="mb-1.5 block text-sm font-semibold text-heading">
					Table Name
				</label>
				<TextInput
					type="text"
					value={tableName}
					onChange={(e) => setTableName(e.target.value)}
					placeholder="data"
				/>
			</div>
			<FileUpload
				value={file}
				uploading={submitting}
				onChange={handleFileChange}
				error={null}
				onError={setError}
				validate={validateCsvFile}
				accept=".csv"
				description="UTF-8 CSV files up to 10 MB (.csv)"
				aria-label="Upload a UTF-8 CSV file"
			/>
		</ModalCreateNewItem>
	);
};
