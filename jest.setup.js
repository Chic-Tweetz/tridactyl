// jsdom has no layout engine so doesn't provide ResizeObserver
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Answer webext.ownTab(), which is called while importing some content modules
browser.runtime.sendMessage.mockImplementation(message =>
  Promise.resolve(message?.type === "owntab_background" ? { id: 1 } : undefined),
);
browser.tabs.insertCSS ??= jest.fn(() => Promise.resolve());
browser.tabs.removeCSS ??= jest.fn(() => Promise.resolve());
