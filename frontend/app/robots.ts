// SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
// SPDX-License-Identifier: Apache-2.0

import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
	return {
		rules: {
			userAgent: '*',
			allow: ['/login', '/llms.txt', '/social-preview.png', '/logo.png'],
			disallow: ['/api/', '/settings/', '/account/'],
		},
	};
}
