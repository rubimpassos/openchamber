import React from 'react';

import { toast } from '@/components/ui';
import { ToolbarTooltipButton } from '@/components/ui/action-toolbar';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useFrameAnnotation } from '@/components/browser/useFrameAnnotation';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import type { BrowserAnnotationPayload } from '@/lib/browser/contract';
import { isVSCodeRuntime } from '@/lib/desktop';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { useI18n } from '@/lib/i18n';
import { createMeasuredHeights } from '@/lib/measuredHeights';
import { pictureDisplayName } from '@/lib/pictureActions';
import { opaqueSurface } from '@/lib/theme/transparency';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import type { ToolPart } from '@/lib/opencode/model';
import type { RenderedPageAsk } from '@/lib/opencode/tools';
import { useConfigStore } from '@/stores/useConfigStore';
import { dispatchPageWaiting } from '@/components/chat/lib/scroll/timelineScrollIntent';
import { useChatSurfaceMode } from '@/components/chat/useChatSurfaceMode';
import { TextSelectionMenu } from '../TextSelectionMenu';
import {
    HTML_RENDER_MIN_HEIGHT,
    buildHtmlRenderDocument,
    clampHtmlRenderHeight,
    htmlRenderFileName,
    isHtmlRenderOpenImageMessage,
    readHtmlRenderFrameMessage,
    type HtmlRenderAnswerState,
    type HtmlRenderImage,
    type HtmlRenderSubmission,
    withPageNote,
} from './htmlRender';
import { pageAnswerSummary } from '../../uiBlocks/answer';
import { NoteOnlyButton, NoteToggle, ShortTextarea } from '../../uiBlocks/NoteField';
import { useRenderPageHtml } from './renderPageImages';
import { saveFile } from './saveFile';
import { useHtmlRenderTheme } from './useHtmlRenderTheme';
import { pageBlocksTurn } from '@/hooks/usePageAsk';
import { HtmlRenderDocument } from './HtmlRenderDocument';
import { useHtmlPageAnswer } from './useHtmlPageAnswer';
import type { ShowToolPopup, ToolPopupContent } from '../types';

const pageHeights = createMeasuredHeights('openchamber.page-heights.v1');

const ToolOutputDialog = lazyWithChunkRecovery(() => import('../ToolOutputDialog'));
const CLOSED_IMAGE_POPUP: ToolPopupContent = { open: false, title: '', content: '' };

const RENDER_IMAGE_EXT_BY_MIME = new Map<string, { expected: string; allowed: readonly string[] }>([
    ['image/png', { expected: 'png', allowed: ['png'] }],
    ['image/jpeg', { expected: 'jpg', allowed: ['jpg', 'jpeg'] }],
    ['image/gif', { expected: 'gif', allowed: ['gif'] }],
    ['image/webp', { expected: 'webp', allowed: ['webp'] }],
    ['image/avif', { expected: 'avif', allowed: ['avif'] }],
]);

const renderImageMimeType = (src: string): string => {
    const match = /^data:(image\/(?:png|jpe?g|gif|webp|avif));base64,/i.exec(src);
    const raw = match?.[1]?.toLowerCase();
    if (!raw) return 'image/png';
    return raw === 'image/jpg' ? 'image/jpeg' : raw;
};

const RENDER_IMAGE_MAX_NAME_LENGTH = 120;

const sanitizeRenderImageFilename = (title: string | undefined, mimeType: string): string | undefined => {
    if (!title || !pictureDisplayName(title)) return undefined;
    const stripped = title
        .replace(/[\p{Cc}\p{Cf}]+/gu, '')
        .replace(/[\\/:*?"<>|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/[\s…]+$/g, '')
        .trim();
    const cleaned = pictureDisplayName(stripped)?.replace(/[\s…]+$/g, '').trim();
    if (!cleaned) return undefined;
    const rule = RENDER_IMAGE_EXT_BY_MIME.get(mimeType);
    if (!rule) return cleaned;
    const trailing = /\.([A-Za-z0-9]{1,5})$/.exec(cleaned);
    if (!trailing || rule.allowed.includes(trailing[1].toLowerCase())) {
        return cleaned;
    }
    const suffix = `.${rule.expected}`;
    const stem = cleaned.slice(0, RENDER_IMAGE_MAX_NAME_LENGTH - suffix.length).replace(/[\s.…]+$/g, '').trim();
    return stem ? `${stem}${suffix}` : undefined;
};

function renderPageImagePopup(images: readonly HtmlRenderImage[], index: number, pageTitle: string): ToolPopupContent | null {
    const gallery = images.map((item) => {
        const mimeType = renderImageMimeType(item.src);
        return {
            url: item.src,
            mimeType,
            filename: sanitizeRenderImageFilename(item.title, mimeType),
        };
    });
    const selected = gallery[index];
    if (!selected) return null;
    return {
        open: true,
        title: pageTitle,
        content: '',
        metadata: { tool: 'html-render-image-preview', filename: selected.filename },
        image: {
            url: selected.url,
            mimeType: selected.mimeType,
            filename: selected.filename,
            gallery,
            index,
        },
    };
}

function useRenderedPageImages(
    frameRef: React.RefObject<HTMLIFrameElement | null>,
    onOpenImage: (images: readonly HtmlRenderImage[], index: number) => void,
) {
    const handlerRef = React.useRef(onOpenImage);
    React.useLayoutEffect(() => {
        handlerRef.current = onOpenImage;
    });
    React.useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const frame = frameRef.current;
            if (!frame || event.source !== frame.contentWindow || !isHtmlRenderOpenImageMessage(event)) return;
            if (frame.ownerDocument.activeElement !== frame || (navigator.userActivation && !navigator.userActivation.isActive)) return;
            const message = readHtmlRenderFrameMessage(event);
            if (message?.kind === 'open-image') handlerRef.current(message.images, message.index);
        };
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [frameRef]);
}

function FullscreenPage({ partId, messageId, html, title, initialHeight, answerState, onSubmit, onDecline, controls, isAnnotating }: {
    partId: string;
    messageId: string;
    html: string;
    title: string;
    initialHeight: number;
    answerState: HtmlRenderAnswerState;
    onSubmit: (submission: HtmlRenderSubmission) => Promise<void>;
    onDecline: () => Promise<boolean>;
    controls: React.ReactNode;
    isAnnotating: boolean;
}) {
    const [height, setHeight] = React.useState(initialHeight);
    const [imagePopup, setImagePopup] = React.useState<ToolPopupContent>(CLOSED_IMAGE_POPUP);
    const frameRef = React.useRef<HTMLIFrameElement>(null);
    const returnFocusRef = React.useRef<HTMLSpanElement>(null);
    const handleContentHeight = React.useCallback((contentHeight: number) => setHeight(Math.ceil(contentHeight)), []);
    const handleOpenImage = React.useCallback((images: readonly HtmlRenderImage[], index: number) => {
        if (isAnnotating) return;
        const next = renderPageImagePopup(images, index, title);
        if (!next) return;
        frameRef.current?.ownerDocument.defaultView?.focus();
        returnFocusRef.current?.focus({ preventScroll: true });
        setImagePopup(next);
    }, [isAnnotating, title]);
    useRenderedPageImages(frameRef, handleOpenImage);
    const handleImagePopupChange = React.useCallback((open: boolean) => {
        setImagePopup((previous) => ({ ...previous, open }));
    }, []);
    const handleImagePopupComplete = React.useCallback((open: boolean) => {
        if (!open) {
            setImagePopup((previous) => (previous.open ? previous : CLOSED_IMAGE_POPUP));
        }
    }, []);
    return (
        <PageSelectionScope messageId={messageId} className="flex min-h-0 flex-col px-5 pb-5">
            <span ref={returnFocusRef} tabIndex={-1} className="sr-only outline-none" />
            <div className="flex min-h-0 flex-1 flex-col" inert={imagePopup.open || undefined}>
                <HtmlRenderDocument
                    partId={partId}
                    html={html}
                    title={title}
                    className="block min-h-0 w-full shrink border-0 bg-transparent"
                    style={{ height }}
                    contained
                    answerState={answerState}
                    onSubmit={onSubmit}
                    onDecline={onDecline}
                    onContentHeight={handleContentHeight}
                    frameRef={frameRef}
                />
                {controls ? <div className="shrink-0">{controls}</div> : null}
            </div>
            {imagePopup.image ? (
                <React.Suspense fallback={null}>
                    <ToolOutputDialog
                        popup={imagePopup}
                        onOpenChange={handleImagePopupChange}
                        onOpenChangeComplete={handleImagePopupComplete}
                        returnFocus={returnFocusRef.current ?? undefined}
                        isMobile={false}
                    />
                </React.Suspense>
            ) : null}
        </PageSelectionScope>
    );
}

function PageSelectionScope({
    messageId,
    className,
    style,
    partId,
    children,
}: {
    messageId: string;
    className?: string;
    style?: React.CSSProperties;
    partId?: string;
    children: React.ReactNode;
}) {
    const scopeRef = React.useRef<HTMLDivElement>(null);
    const chatSurfaceMode = useChatSurfaceMode();
    const showMessageTTSButtons = useConfigStore((state) => state.showMessageTTSButtons);
    return (
        <div ref={scopeRef} className={className} style={style} data-html-render={partId}>
            {children}
            <TextSelectionMenu
                containerRef={scopeRef}
                readingKey={messageId}
                canReadAloud={chatSurfaceMode !== 'mini-chat' && showMessageTTSButtons}
                frameSelections
            />
        </div>
    );
}

interface HtmlRenderFrameProps {
    part: ToolPart;
    html: string;
    title: string;
    ask: RenderedPageAsk;
    retained?: boolean;
    onShowPopup?: ShowToolPopup;
}

export function HtmlRenderFrame({ part, html, title, ask, retained = false, onShowPopup }: HtmlRenderFrameProps) {
    const { t } = useI18n();
    const chatSurfaceMode = useChatSurfaceMode();
    const partId = part.id;
    const messageId = part.messageID;
    const theme = useHtmlRenderTheme();
    const liveHtml = useRenderPageHtml(part, retained ? '' : html);
    const loadedHtml = retained ? html : liveHtml;
    const pageHtml = loadedHtml ?? html;
    const [height, setHeight] = React.useState(() => pageHeights.get(partId) ?? HTML_RENDER_MIN_HEIGHT);
    const [fullscreen, setFullscreen] = React.useState(false);

    const frameRef = React.useRef<HTMLIFrameElement>(null);
    const returnFocusRef = React.useRef<HTMLSpanElement>(null);
    const directory = useEffectiveDirectory() ?? '';
    const describePage = React.useCallback((payload: BrowserAnnotationPayload): BrowserAnnotationPayload => (
        { ...payload, pageUrl: '', pageTitle: title }
    ), [title]);
    const annotation = useFrameAnnotation({
        frameRef,
        directory,
        pageKey: partId,
        intro: t('chat.htmlRender.annotate.intro'),
        describePage,
    });

    const handleContentHeight = React.useCallback((contentHeight: number) => {
        const next = clampHtmlRenderHeight(contentHeight);
        pageHeights.set(partId, next);
        setHeight(next);
    }, [partId]);

    const isMobile = useUIStore((state) => state.isMobile);
    const [ownImagePopup, setOwnImagePopup] = React.useState<ToolPopupContent>(CLOSED_IMAGE_POPUP);
    const handleOpenImage = React.useCallback((images: readonly HtmlRenderImage[], index: number) => {
        if (annotation.isAnnotating) return;
        const next = renderPageImagePopup(images, index, title);
        if (!next) return;
        frameRef.current?.ownerDocument.defaultView?.focus();
        returnFocusRef.current?.focus({ preventScroll: true });
        if (onShowPopup) {
            onShowPopup(next, returnFocusRef.current ?? undefined);
        } else {
            setOwnImagePopup(next);
        }
    }, [annotation.isAnnotating, onShowPopup, title]);
    useRenderedPageImages(frameRef, handleOpenImage);
    const handleOwnImagePopupChange = React.useCallback((open: boolean) => {
        setOwnImagePopup((previous) => ({ ...previous, open }));
    }, []);
    const handleOwnImagePopupComplete = React.useCallback((open: boolean) => {
        if (!open) {
            setOwnImagePopup((previous) => (previous.open ? previous : CLOSED_IMAGE_POPUP));
        }
    }, []);
    const canDownload = !isVSCodeRuntime();
    const handleDownload = React.useCallback(async () => {
        const fileName = htmlRenderFileName(title);
        const file = new File([buildHtmlRenderDocument(pageHtml, theme)], fileName, { type: 'text/html' });
        try {
            await saveFile(file);
        } catch {
            toast.error(t('chat.htmlRender.downloadFailed'));
        }
    }, [pageHtml, t, theme, title]);

    const [note, setNote] = React.useState('');
    const [noteOpen, setNoteOpen] = React.useState(false);
    const {
        answerState, submit, sendDecline, declineInPage, setDeclineInPage, waiting, declineButton, declineConfirmDialog,
        status, submitting, busy, decline, notDrawnSent, reportNotDrawn, offline,
    } = useHtmlPageAnswer({ sessionId: part.sessionID, callId: part.callID, ask, hasNote: note.trim().length > 0 });
    const handleSubmit = React.useCallback(
        (submission: HtmlRenderSubmission) => submit(withPageNote(submission, note, t('chat.uiBlock.note.label'))),
        [submit, note, t],
    );
    const answerWithNoteOnly = React.useCallback(() => {
        const trimmed = note.trim();
        if (!trimmed) return;
        submit({ summary: pageAnswerSummary(`${t('chat.uiBlock.note.label')}: ${trimmed}`), data: { note: trimmed } }, 'note').catch(() => {});
    }, [submit, note, t]);
    const [scriptErrors, setScriptErrors] = React.useState<string[] | null>(null);
    const notDrawn = scriptErrors !== null && (waiting || notDrawnSent || ask.kind === 'not-drawn');
    const handleScriptError = React.useCallback((errors: string[]) => {
        setScriptErrors(errors);
        reportNotDrawn(errors);
    }, [reportNotDrawn]);
    const canAnnotate = !isVSCodeRuntime() && loadedHtml !== null && !notDrawn;
    const blocking = waiting && pageBlocksTurn(ask);
    const noteOffered = waiting && !notDrawn && loadedHtml !== null;
    const [controlsShown, setControlsShown] = React.useState(false);
    if ((noteOffered || (waiting && declineInPage === false)) && !controlsShown) setControlsShown(true);
    const settled = controlsShown && !waiting && !notDrawn;
    const noteShown = noteOffered || settled;
    const rowShown = declineButton !== null || (noteShown && noteOpen) || (settled && declineInPage === false);
    const answerControls = noteShown || declineButton ? (
        <>
            {noteShown ? (
                <div className="mt-2 flex min-h-6 flex-col gap-2" data-html-render-note="">
                    {noteOpen ? (
                        <ShortTextarea
                            value={note}
                            placeholder={t('chat.uiBlock.note.placeholder')}
                            aria-label={t('chat.uiBlock.note.label')}
                            disabled={submitting !== null || settled}
                            onChange={(event) => setNote(event.target.value)}
                            rows={2}
                            autoFocus={!settled}
                        />
                    ) : settled ? (rowShown ? null : status(true)) : <NoteToggle onOpen={() => setNoteOpen(true)} />}
                </div>
            ) : null}
            {rowShown ? (
                <div className="mt-2 flex min-h-8 flex-wrap items-center gap-2">
                    {settled ? status(true) : null}
                    {noteOffered && noteOpen ? (
                        <NoteOnlyButton
                            outline
                            note={note}
                            disabled={busy || decline !== 'idle'}
                            feedback={submitting === 'note' ? 'pending' : null}
                            onAnswer={answerWithNoteOnly}
                        />
                    ) : null}
                    {declineButton}
                </div>
            ) : null}
        </>
    ) : null;
    const blockRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (blocking) dispatchPageWaiting(blockRef.current);
    }, [height, blocking]);

    return (
        <div ref={blockRef} className="group/html-render my-2" data-waiting-page={blocking ? partId : undefined}>
        <span ref={returnFocusRef} tabIndex={-1} className="sr-only outline-none" />
        {waiting && offline ? <p className="typography-meta text-muted-foreground">{t('connection.unavailable.reconnectToSubmit')}</p> : null}
        {isMobile ? null : (
            <div className={cn(
                'flex h-6 items-center justify-end gap-0.5 opacity-0 transition-opacity duration-150 has-[:focus-visible]:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100',
                annotation.isAnnotating && 'opacity-100',
            )}>
                {canAnnotate ? (
                    <ToolbarTooltipButton
                        label={t('contextPanel.browser.annotate.toggle')}
                        icon="markup"
                        pressed={annotation.isAnnotating}
                        onClick={annotation.toggle}
                    />
                ) : null}
                {notDrawn || loadedHtml === null ? null : (
                    <ToolbarTooltipButton label={t('chat.htmlRender.fullscreen')} icon="fullscreen" onClick={() => setFullscreen(true)} />
                )}
                {canDownload ? (
                    <ToolbarTooltipButton label={t('chat.htmlRender.download')} icon="download" onClick={() => { void handleDownload(); }} />
                ) : null}
            </div>
        )}
        <PageSelectionScope messageId={messageId} partId={partId} className={cn('relative', notDrawn && 'hidden')} style={{ height }}>
            {loadedHtml === null ? (
                <div className="flex items-center gap-1 typography-meta text-muted-foreground" data-html-render-loading="">
                    <Spinner className="size-3.5" aria-hidden />
                    {t('chat.htmlRender.loadingImages')}
                </div>
            ) : (
                <HtmlRenderDocument
                    partId={partId}
                    html={loadedHtml}
                    title={title}
                    className="block size-full border-0 bg-transparent"
                    style={chatSurfaceMode === 'peek' ? { backgroundColor: opaqueSurface(theme.variables['--background']) } : undefined}
                    answerState={answerState}
                    onSubmit={handleSubmit}
                    onDecline={sendDecline}
                    onDeclinePlaced={setDeclineInPage}
                    onScriptError={handleScriptError}
                    onContentHeight={handleContentHeight}
                    frameRef={frameRef}
                />
            )}
            {!onShowPopup && ownImagePopup.image ? (
                <React.Suspense fallback={null}>
                    <ToolOutputDialog
                        popup={ownImagePopup}
                        onOpenChange={handleOwnImagePopupChange}
                        onOpenChangeComplete={handleOwnImagePopupComplete}
                        returnFocus={returnFocusRef.current ?? undefined}
                        isMobile={isMobile}
                    />
                </React.Suspense>
            ) : null}
            {isMobile ? null : (
                <>
                    <Dialog open={fullscreen} onOpenChange={setFullscreen}>
                        <DialogContent className="max-w-[min(72rem,100%)] gap-0 overflow-hidden bg-background p-0">
                            <DialogTitle className="truncate px-5 py-4 pe-12">{title}</DialogTitle>
                            {fullscreen ? (
                                <FullscreenPage
                                    partId={partId}
                                    messageId={messageId}
                                    html={pageHtml}
                                    title={title}
                                    initialHeight={height}
                                    answerState={answerState}
                                    onSubmit={handleSubmit}
                                    onDecline={sendDecline}
                                    controls={answerControls}
                                    isAnnotating={annotation.isAnnotating}
                                />
                            ) : null}
                        </DialogContent>
                    </Dialog>
                </>
            )}
        </PageSelectionScope>
        {notDrawn ? <div className="typography-meta text-[var(--status-error-text)]" data-html-render-not-drawn="">{t('chat.htmlRender.pageNotDrawn')}</div> : null}
        {answerControls}
        {declineConfirmDialog}
        {settled ? null : status(false)}
        </div>
    );
}
