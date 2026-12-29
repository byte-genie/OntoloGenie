// SPDX-FileCopyrightText: Copyright (c) 2024-2026, NVIDIA CORPORATION & AFFILIATES.
// All rights reserved.
// SPDX-License-Identifier: Apache-2.0

'use client';

import { EmptyState } from '@/common/EmptyState';
import { EmptyStateVariant } from '@/enums/emptyState';

// Blocks the chat conversation area when the semantic layer hasn't been
// calculated yet: the agent can't answer questions without it.
export const SemanticNotReady = () => (
	<EmptyState
		variant={EmptyStateVariant.Welcome}
		illustration={
			<div className="flex h-12 w-12 items-center justify-center rounded-xl bg-action-light-hover">
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img src="/logo.png" alt="" className="h-7 w-auto" />
			</div>
		}
		title="Semantic Model Not Ready"
		description="Open Configurations → ByteGenie Semantic Studio to build or link a ByteGenie semantic model before asking questions."
	/>
);
