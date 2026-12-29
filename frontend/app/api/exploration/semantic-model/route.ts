// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import { withPermission } from '@/auth/with-auth';
import { PROXY_CACHE_CONTROL } from '@/auth/proxy-backend';
import { buildInternalIdentityHeaders } from '@/lib/internalIdentity';

const PYTHON_API_URL = process.env.PYTHON_API_URL ?? 'http://127.0.0.1:3101';

export const GET = withPermission({ catalog: ['read'] })(async (req, { user }) => {
	const url = new URL(req.url);
	const dbId = url.searchParams.get('database')?.trim();
	const payload = {
		format: 'json',
		databases: dbId ? [dbId] : [],
	};

	const headers: Record<string, string> = {
		Accept: 'application/json',
		'Content-Type': 'application/json',
		...buildInternalIdentityHeaders(user.id),
	};

	const upstream = await fetch(`${PYTHON_API_URL}/api/model/export`, {
		method: 'POST',
		headers,
		body: JSON.stringify(payload),
	});

	const body = await upstream.arrayBuffer();
	return new Response(body, {
		status: upstream.status,
		headers: {
			'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
			'Cache-Control': PROXY_CACHE_CONTROL,
		},
	});
});
