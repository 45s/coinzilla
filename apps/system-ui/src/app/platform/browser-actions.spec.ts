import { describe, expect, it, vi } from 'vitest';

import { createBrowserActions } from './browser-actions';

function createDocument(clipboard?: Clipboard) {
  const anchor = {
    href: '',
    download: '',
    click: vi.fn(),
  } as unknown as HTMLAnchorElement;
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:scenario-run');
  const crypto = { randomUUID: vi.fn(() => 'browser-id') };
  const revokeObjectURL = vi.fn();
  const confirm = vi.fn(() => true);
  const view = {
    navigator: { clipboard },
    crypto,
    confirm,
    Blob,
    URL: { createObjectURL, revokeObjectURL },
  } as unknown as Window;
  const document = {
    defaultView: view,
    createElement: vi.fn((tagName: string) => tagName === 'a' ? anchor : ({
      style: {},
      setAttribute: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn(),
      value: '',
    })),
    body: { appendChild: vi.fn() },
    execCommand: vi.fn(() => true),
  } as unknown as Document;
  return { document, anchor, createObjectURL, revokeObjectURL, clipboard, crypto, confirm, getCreatedBlob: () => createObjectURL.mock.calls[0]?.[0] ?? null };
}

describe('browser actions infrastructure adapter', () => {
  it('creates unique identifiers through the browser crypto adapter', () => {
    const { document, crypto } = createDocument();
    const actions = createBrowserActions(document);

    expect(actions.createId()).toBe('browser-id');
    expect(crypto.randomUUID).toHaveBeenCalledOnce();
  });

  it('copies text through the browser clipboard port', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) } as unknown as Clipboard;
    const { document } = createDocument(clipboard);
    const actions = createBrowserActions(document);

    await actions.copyText('scenario evidence');
    expect(clipboard.writeText, 'Copy must delegate the exact text to the browser clipboard.').toHaveBeenCalledWith('scenario evidence');
  });

  it('falls back to document copy when the Clipboard API is unavailable', async () => {
    const { document } = createDocument();
    const actions = createBrowserActions(document);

    await actions.copyText('diagnostic evidence');
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(document.body.appendChild).toHaveBeenCalledOnce();
  });

  it('requires explicit user confirmation through the browser adapter', () => {
    const { document, confirm } = createDocument();
    const actions = createBrowserActions(document);

    expect(actions.confirm('Delete this DSR profile?'), 'The adapter must return the browser confirmation decision.').toBe(true);
    expect(confirm, 'The adapter must show the exact confirmation prompt.').toHaveBeenCalledWith('Delete this DSR profile?');
  });

  it('downloads text through a temporary object URL and revokes it', async () => {
    const { document, anchor, createObjectURL, revokeObjectURL, getCreatedBlob } = createDocument();
    const actions = createBrowserActions(document);

    actions.downloadText('scenario-run.json', '{"runId":"run-1"}', 'application/json');
    expect(createObjectURL, 'Download must create a browser object URL for the generated file.').toHaveBeenCalledTimes(1);
    expect(anchor.href, 'The temporary object URL must be assigned to the download anchor.').toBe('blob:scenario-run');
    expect(anchor.download, 'The download anchor must preserve the requested file name.').toBe('scenario-run.json');
    expect(anchor.click, 'The download adapter must activate the anchor.').toHaveBeenCalledTimes(1);
    expect(revokeObjectURL, 'The temporary object URL must be revoked after the download click.').toHaveBeenCalledWith('blob:scenario-run');
    const blob = getCreatedBlob();
    expect(blob, 'The browser download must create a Blob from the supplied text.').not.toBeNull();
    if (blob === null) return;
    expect(blob.type, 'The download adapter must preserve the requested MIME type.').toBe('application/json');
    await expect(blob.text(), 'The download blob must contain the exact supplied text.').resolves.toBe('{"runId":"run-1"}');
  });

  it('reports unavailable clipboard and download environments explicitly', async () => {
    const noClipboard = createDocument(undefined);
    vi.mocked(noClipboard.document.execCommand).mockReturnValue(false);
    const actions = createBrowserActions(noClipboard.document);
    await expect(actions.copyText('text'), 'Clipboard failure must be explicit when both browser clipboard paths reject the copy.').rejects.toThrow(
      'Clipboard copy was rejected by the browser.',
    );

    const noWindow = createBrowserActions({ defaultView: null } as unknown as Document);
    expect(() => noWindow.downloadText('file.txt', 'text'), 'Download must fail explicitly without a browser window.').toThrow(
      'Browser download unavailable.',
    );
    expect(noWindow.confirm('Delete?'), 'Destructive actions must fail closed when browser confirmation is unavailable.').toBe(false);
  });
});
