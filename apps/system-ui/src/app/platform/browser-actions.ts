export interface BrowserActions {
  copyText(text: string): Promise<void>;
  confirm(message: string): boolean;
  createId(): string;
  downloadText(fileName: string, content: string, mimeType?: string): void;
}

export function createBrowserActions(document: Document): BrowserActions {
  return {
    confirm(message: string): boolean {
      const view = document.defaultView;
      if (!view || typeof view.confirm !== 'function') {
        return false;
      }
      try {
        return view.confirm(message);
      } catch {
        return false;
      }
    },

    createId(): string {
      const view = document.defaultView;
      if (!view || typeof view.crypto?.randomUUID !== 'function') {
        throw new Error('Secure browser ID generation unavailable.');
      }
      return view.crypto.randomUUID();
    },

    async copyText(text: string): Promise<void> {
      const clipboard = document.defaultView?.navigator.clipboard;
      if (clipboard) {
        try {
          await clipboard.writeText(text);
          return;
        } catch {
          // Fall through to the document-scoped compatibility path.
        }
      }

      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      try {
        field.select();
        field.setSelectionRange(0, field.value.length);
        if (!document.execCommand('copy')) {
          throw new Error('Clipboard copy was rejected by the browser.');
        }
      } finally {
        field.remove();
      }
    },

    downloadText(fileName: string, content: string, mimeType = 'application/json'): void {
      const view = document.defaultView;
      if (!view) {
        throw new Error('Browser download unavailable.');
      }

      const blob = new view.Blob([content], { type: mimeType });
      const objectUrl = view.URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = fileName;
        anchor.click();
      } finally {
        view.URL.revokeObjectURL(objectUrl);
      }
    },
  };
}
