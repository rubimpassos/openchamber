import { z } from 'zod';

import { botArtifactReferenceSchema, nativeBotArtifactReferenceSchema, type BotArtifactRead } from '@/lib/bots/artifacts';
import type { ToolPart, ToolState } from '@/lib/opencode/model';
import type { RenderedPageAsk } from '@/lib/opencode/tools';
import type { RetainedMarkdownImages } from '../../markdown/markdown-media-context';
import { parseOpenChamberEnvelope } from './openChamberToolEnvelope';
import { inlineRenderPageImages } from './renderPageImages';

const namedIn = <Named,>(named: z.ZodType<Named>) => {
    const result = z.object({ artifact: named });
    const metadata = z.object({ openchamber: result });
    return (state: ToolState): Named | null => {
        if ('metadata' in state) {
            const captured = metadata.safeParse(state.metadata);
            if (captured.success) return captured.data.openchamber.artifact;
        }
        if (state.status !== 'completed') return null;
        const envelope = parseOpenChamberEnvelope(state.output);
        if (!envelope?.ok) return null;
        return result.safeParse(envelope.data).data?.artifact ?? null;
    };
};

export const retainedPageReference = namedIn(botArtifactReferenceSchema);
const declaredArtifact = namedIn(z.json());

export type NativePageReference =
    | { readonly kind: 'none' }
    | { readonly kind: 'named'; readonly artifactId: string }
    | { readonly kind: 'unverified' };

const NO_REFERENCE: NativePageReference = { kind: 'none' };
const UNVERIFIED_REFERENCE: NativePageReference = { kind: 'unverified' };

export function nativePageReference({ sessionID, messageID, callID, state }: Pick<ToolPart, 'sessionID' | 'messageID' | 'callID' | 'state'>): NativePageReference {
    const declared = declaredArtifact(state);
    if (declared === null) return NO_REFERENCE;
    const reference = nativeBotArtifactReferenceSchema.safeParse(declared).data;
    if (!reference) return UNVERIFIED_REFERENCE;
    const { source } = reference;
    return source.sessionId === sessionID && source.messageId === messageID && source.callId === callID
        ? { kind: 'named', artifactId: reference.id }
        : UNVERIFIED_REFERENCE;
}

type RetainedPagePayload = Extract<BotArtifactRead['payload'], { version: 1 }>;

const retainedImages = (payload: RetainedPagePayload): RetainedMarkdownImages => new Map(
    payload.assets.flatMap((asset) => (asset.status === 'ready'
        ? [[asset.source, `data:${asset.mime};base64,${asset.data}`] as const]
        : [])),
);

const RETAINED_PAGE_POLICY = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data:',
    "form-action 'none'",
].join('; ');
const POLICY_MARKUP = `<meta http-equiv="Content-Security-Policy" content="${RETAINED_PAGE_POLICY}">`;

function doctypeEnd(html: string): number {
    const lead = /\s+|<!--[\s\S]*?-->/y;
    let at = 0;
    while (lead.test(html)) at = lead.lastIndex;
    const doctype = /<!doctype[^>]*>/iy;
    doctype.lastIndex = at;
    return doctype.test(html) ? doctype.lastIndex : 0;
}

function underPolicy(html: string): string {
    const at = doctypeEnd(html);
    return `${html.slice(0, at)}${POLICY_MARKUP}${html.slice(at)}`;
}

function unreachable(value: never): never {
    throw new TypeError(`Unknown retained page: ${JSON.stringify(value)}`);
}

export type RetainedDrawing =
    | { readonly format: 'html'; readonly document: string; readonly shareable: string }
    | { readonly format: 'ui'; readonly images: RetainedMarkdownImages; readonly program: string };

export function retainedDrawing(payload: RetainedPagePayload): RetainedDrawing {
    const images = retainedImages(payload);
    switch (payload.body.format) {
        case 'html': {
            const shareable = inlineRenderPageImages(payload.body.content, images);
            return { format: 'html', document: underPolicy(shareable), shareable };
        }
        case 'ui': return { format: 'ui', images, program: payload.body.content };
        default: return unreachable(payload.body);
    }
}

export function settledPageAsk(page: BotArtifactRead['page']): RenderedPageAsk {
    if (!page) return { kind: 'show' };
    switch (page.kind) {
        case 'answered': {
            const answered = { kind: 'answered', summary: page.summary, data: page.data } as const;
            return page.undelivered ? { ...answered, undelivered: true } : answered;
        }
        case 'declined':
        case 'not-drawn':
            return page.undelivered ? { kind: page.kind, undelivered: true } : { kind: page.kind };
        case 'unanswered':
        case 'answered-in-chat':
        case 'chat-sent-earlier':
            return { kind: page.kind };
        case 'show':
        case 'waiting':
        case 'later':
            return { kind: 'show' };
        default:
            return unreachable(page);
    }
}
