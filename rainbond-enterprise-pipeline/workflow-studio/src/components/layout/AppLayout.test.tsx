import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmbeddedModeContext } from '@/contexts/EmbeddedModeContext';
import { AppLayout } from './AppLayout';

let notify: () => void;
const disconnect = vi.fn();
let frame: HTMLIFrameElement;

beforeEach(() => {
  frame = document.createElement('iframe');
  document.body.appendChild(frame);
  vi.spyOn(window, 'frameElement', 'get').mockReturnValue(frame);
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ top: 160 } as DOMRect);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notify = callback; }
    observe() { /* driven explicitly after a list resize */ }
    disconnect = disconnect;
  });
});
afterEach(() => { cleanup(); frame.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); disconnect.mockClear(); });

it('fits the embedded list to its loaded content and disconnects on navigation', () => {
  const { container, unmount } = render(<EmbeddedModeContext.Provider value><AppLayout><div>服务端列表</div></AppLayout></EmbeddedModeContext.Provider>);
  const main = container.querySelector('main')!;
  Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 580 });
  act(() => notify());
  expect(frame.style.height).toBe('580px');
  Object.defineProperty(main, 'scrollHeight', { value: 300 });
  act(() => notify());
  expect(frame.style.height).toBe('300px');
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it('keeps the editor below the host title and adapts when the host window resizes', () => {
  render(<EmbeddedModeContext.Provider value><AppLayout workspace><div>编辑器</div></AppLayout></EmbeddedModeContext.Provider>);
  expect(frame.style.height).toBe('716px');
  vi.stubGlobal('innerHeight', 760);
  act(() => window.dispatchEvent(new Event('resize')));
  expect(frame.style.height).toBe('576px');
  vi.stubGlobal('innerHeight', 500);
  act(() => window.dispatchEvent(new Event('resize')));
  expect(frame.style.height).toBe('480px');
});

it('expands the embedded list frame to fit open dialogs and restores list height when closed', async () => {
  const { container } = render(<EmbeddedModeContext.Provider value><AppLayout><div>空列表</div></AppLayout></EmbeddedModeContext.Provider>);
  const main = container.querySelector('main')!;
  Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 220 });
  act(() => notify());
  expect(frame.style.height).toBe('280px');

  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('data-state', 'open');
  Object.defineProperty(dialog, 'scrollHeight', { configurable: true, value: 520 });
  await act(async () => {
    document.body.appendChild(dialog);
    await Promise.resolve();
  });
  expect(frame.style.height).toBe('716px');

  Object.defineProperty(dialog, 'scrollHeight', { configurable: true, value: 780 });
  await act(async () => {
    dialog.setAttribute('data-state', 'open');
    notify();
    await Promise.resolve();
  });
  expect(frame.style.height).toBe('828px');

  await act(async () => {
    dialog.remove();
    await Promise.resolve();
  });
  expect(frame.style.height).toBe('280px');
});
