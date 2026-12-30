// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

config({ path: '../.env' });

const buildPrismaDatasourceUrl = (): string => {
	const user = process.env.POSTGRES_USER;
	const password = process.env.POSTGRES_PASSWORD;
	const database = process.env.POSTGRES_DATABASE;
	if (!user && process.env.DATABASE_URL?.trim()) {
		const raw = process.env.DATABASE_URL.trim();
		const normalized = raw.startsWith('postgres://')
			? `postgresql://${raw.slice('postgres://'.length)}`
			: raw;
		const parsed = new URL(normalized);
		parsed.searchParams.set('schema', 'frontend');
		return parsed.toString();
	}
	const u = user ?? 'postgres';
	const pw = password ?? '';
	const host = process.env.POSTGRES_HOST ?? 'localhost';
	const port = process.env.POSTGRES_PORT ?? '5432';
	const db = database ?? 'auto_ontology';
	return `postgresql://${encodeURIComponent(u)}:${encodeURIComponent(pw)}@${host}:${port}/${db}?schema=frontend`;
};

export default defineConfig({
	schema: 'prisma/schema.prisma',
	migrations: {
		path: 'prisma/migrations',
	},
	datasource: {
		// `?schema=frontend` is load-bearing. Prisma issues unqualified DDL and
		// lets the connection's search_path decide where it lands; without this
		// the tables follow the server default, which resolves `"$user"` to the
		// `auto_ontology` schema because the role is also called `auto_ontology`.
		url: buildPrismaDatasourceUrl(),
	},
});
