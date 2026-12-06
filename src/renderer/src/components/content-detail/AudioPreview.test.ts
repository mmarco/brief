// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const library = vi.hoisted(() => ({
  pause: vi.fn(),
  destroy: vi.fn(),
  options: null as Record<string, unknown> | null,
}));
vi.mock('plyr', () => ({
  default: class {
    private original: HTMLAudioElement;
    private container: HTMLDivElement;
    constructor(audio: HTMLAudioElement, options: Record<string, unknown>) {
      library.options = options;
      this.original = audio.cloneNode(true) as HTMLAudioElement;
      this.container = document.createElement('div');
      this.container.className = 'plyr';
      audio.replaceWith(this.container);
      this.container.append(audio);
    }
    pause = library.pause;
    destroy = () => {
      library.destroy();
      this.container.replaceWith(this.original);
    };
  },
}));
import AudioPreview from './AudioPreview';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('uses local supplied controls and stops playback/source loading when the selection leaves', () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}),
    load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    act(() =>
      root.render(
        React.createElement(AudioPreview, { url: 'brief-media://opaque', mimeType: 'audio/mpeg', label: 'audio.mp3' }),
      ),
    );
    const audio = host.querySelector('audio')!;
    expect(audio.autoplay).toBe(false);
    expect(library.options).toMatchObject({
      autoplay: false,
      storage: { enabled: false },
      keyboard: { global: false },
    });
    expect(JSON.stringify(library.options)).not.toMatch(/https?:|cdn/);
    act(() => root.unmount());
    expect(library.pause).toHaveBeenCalled();
    expect(library.destroy).toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
    expect(load).toHaveBeenCalled();
    expect(audio.querySelector('source')!.hasAttribute('src')).toBe(false);
  } finally {
    pause.mockRestore();
    load.mockRestore();
  }
});
it('keeps one supplied player through StrictMode replay and a normalized source replacement', () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}),
    load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    act(() =>
      root.render(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(AudioPreview, {
            url: 'brief-media://first',
            mimeType: 'audio/flac',
            label: 'audio.flac',
          }),
        ),
      ),
    );
    expect(host.querySelectorAll('.plyr')).toHaveLength(1);
    expect(host.querySelector('source')!.getAttribute('src')).toBe('brief-media://first');
    const retired = host.querySelector('audio')!;
    act(() =>
      root.render(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(AudioPreview, {
            url: 'brief-media://normalized',
            mimeType: 'audio/mp4',
            label: 'audio.flac',
          }),
        ),
      ),
    );
    expect(host.querySelectorAll('.plyr')).toHaveLength(1);
    expect(host.querySelector('source')!.getAttribute('src')).toBe('brief-media://normalized');
    expect(retired.querySelector('source')!.hasAttribute('src')).toBe(false);
    act(() => root.unmount());
    expect(host.querySelector('audio')).toBeNull();
  } finally {
    pause.mockRestore();
    load.mockRestore();
  }
});

it('keeps volume keyboard, pointer and wheel input inside the supplied player without suppressing native defaults', () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}),
    load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const host = document.createElement('div'),
    root = createRoot(host),
    navigate = vi.fn();
  try {
    act(() =>
      root.render(
        React.createElement(
          'div',
          { onKeyDown: navigate, onPointerDown: navigate, onWheel: navigate },
          React.createElement(AudioPreview, {
            url: 'brief-media://volume',
            mimeType: 'audio/mpeg',
            label: 'audio.mp3',
          }),
        ),
      ),
    );
    const volume = document.createElement('input');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '1';
    volume.step = '0.05';
    volume.value = '0.5';
    host.querySelector('.plyr')!.append(volume);
    const playerKey = vi.fn();
    volume.addEventListener('keydown', playerKey);
    for (const event of [
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
      new Event('pointerdown', { bubbles: true, cancelable: true }),
      new WheelEvent('wheel', { bubbles: true, cancelable: true }),
    ]) {
      act(() => {
        volume.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(playerKey).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    act(() => root.unmount());
  } finally {
    pause.mockRestore();
    load.mockRestore();
  }
});
