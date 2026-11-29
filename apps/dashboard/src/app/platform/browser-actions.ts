export interface BrowserActions {
  copyText(text: string): Promise<void>;
  createId(): string;
  downloadText(fileName: string, content: string, mimeType?: string): void;
}

export function createBrowserActions(document: Document): BrowserActions {
  return {
    createId(): string {
      const randomUUID = document.defaultView?.crypto.randomUUID;
      if (!randomUUID) {
        throw new Error('Secure browser ID generation unavailable.');
      }
      return randomUUID.call(document.defaultView?.crypto);
    },

    async copyText(text: string): Promise<void> {
      const clipboard = document.defaultView?.navigator.clipboard;
      if (!clipboard) {
        throw new Error('Clipboard API unavailable.');
      }
      await clipboard.writeText(text);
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
