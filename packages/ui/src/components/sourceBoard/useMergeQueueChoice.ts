import * as React from 'react';

import type { RememberedMergeMethod } from '@/components/views/git/mergeMethodPreference';
import type { ChangeRequestMergeOptions, RepositoryChangeRequestReference } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import type { MergeMethod } from '@/lib/source-control/types';

const BYPASS_METHOD_LABELS = {
    merge: 'sourceBoard.merge.bypass.merge',
    squash: 'sourceBoard.merge.bypass.squash',
    rebase: 'sourceBoard.merge.bypass.rebase',
} as const;

export function useMergeQueueChoice({ pull, mergeOptions, mergesChangeRequests, mergeMethods }: {
    pull: RepositoryChangeRequestReference | null;
    mergeOptions: ChangeRequestMergeOptions | undefined;
    mergesChangeRequests: boolean;
    mergeMethods: MergeMethod[];
}) {
    const { t } = useI18n();
    // A base branch with a merge queue lands a PR through the queue, as on
    // GitHub: "Merge when ready". Someone who may bypass the rules can pick
    // a method and merge at once instead; that choice is never remembered.
    const queue = mergesChangeRequests ? mergeOptions?.queue ?? null : null;
    const pullKey = pull ? `${pull.sourceRepo.owner}/${pull.sourceRepo.repo}#${pull.number}` : null;
    const [bypassChoice, setBypassChoice] = React.useState<{ pull: string; method: RememberedMergeMethod } | null>(null);
    const bypassMethods = queue && mergeOptions?.canBypass
        ? mergeMethods.filter((method): method is RememberedMergeMethod => method !== 'submit')
        : [];
    const bypassMethod = bypassChoice && bypassChoice.pull === pullKey && bypassMethods.includes(bypassChoice.method) ? bypassChoice.method : null;
    const whenReady = queue !== null && bypassMethod === null;
    const chooseMergeMode = (value: string) => {
        const method = bypassMethods.find((candidate) => candidate === value);
        setBypassChoice(method && pullKey ? { pull: pullKey, method } : null);
    };
    // What the merge control offers with a queue: the queue and, for someone
    // who may bypass it, each method at once.
    const queueChoices: { value: string; label: string }[] | null = queue
        ? [
            { value: 'queue', label: t('sourceBoard.merge.whenReady') },
            ...bypassMethods.map((method) => ({ value: method, label: t(BYPASS_METHOD_LABELS[method]) })),
        ]
        : null;
    return { queue, bypassMethod, whenReady, chooseMergeMode, queueChoices };
}
