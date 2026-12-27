import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import * as THREE from 'three';
import { useArtTexture } from '../../src/components/shelf3d/useArtTexture';

afterEach(() => vi.restoreAllMocks());

function mockImages() {
  // No GPU or canvas renderer is needed to test the loader lifecycle.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  return vi
    .spyOn(THREE.TextureLoader.prototype, 'load')
    .mockImplementation(() => new THREE.Texture());
}

const draw = () => document.createElement('canvas');

describe('shelf artwork loading', () => {
  it('shows generated art while a requested cover downloads', () => {
    const load = mockImages();
    const fallback = vi.fn(draw);
    const { result, rerender } = renderHook(
      (visible) =>
        useArtTexture(
          visible ? 'cover.png' : null,
          visible ? fallback : draw,
          fallback
        ),
      { initialProps: false }
    );
    expect(load).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    rerender(true);
    expect(load).toHaveBeenCalledOnce();
    expect(fallback).toHaveBeenCalledOnce();
    expect(result.current.ready).toBe(false);
    const texture = new THREE.Texture(new Image());
    act(() => load.mock.calls[0][1]!(texture));
    expect(result.current.texture).toBe(texture);
    expect(result.current.ready).toBe(true);
  });

  it('draws missing art immediately and disposes its texture on unmount', () => {
    const load = mockImages();
    const { result, unmount } = renderHook(() => useArtTexture(null, draw));
    expect(load).not.toHaveBeenCalled();
    expect(result.current.ready).toBe(true);
    expect(result.current.texture).toBeInstanceOf(THREE.CanvasTexture);
    const dispose = vi.spyOn(result.current.texture, 'dispose');
    unmount();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps real artwork after a successful CORS retry without drawing a fallback', () => {
    const load = mockImages();
    const fallback = vi.fn(draw);
    const { result, rerender } = renderHook(
      (paint) => useArtTexture('spine.png', paint),
      { initialProps: fallback }
    );
    expect(result.current.ready).toBe(false);
    expect(load.mock.contexts[0]).toMatchObject({ crossOrigin: 'anonymous' });
    act(() => load.mock.calls[0][3]!(new Error()));
    expect(load.mock.calls[1][0]).toBe('spine.png?cors=1');
    expect(result.current.ready).toBe(false);
    const texture = new THREE.Texture(new Image());
    act(() => load.mock.calls[1][1]!(texture));
    rerender(vi.fn(draw));
    expect(result.current.ready).toBe(true);
    expect(result.current.texture).toBe(texture);
    expect(result.current.image).toBe(texture.image);
    expect(fallback).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('repaints a failed image on color changes without refetching it', () => {
    const load = mockImages();
    const initial = vi.fn(draw);
    const { result, rerender } = renderHook(
      (paint) => useArtTexture('cover.png?v=2', paint),
      { initialProps: initial }
    );
    act(() => load.mock.calls[0][3]!(new Error()));
    expect(load.mock.calls[1][0]).toBe('cover.png?v=2&cors=1');
    act(() => load.mock.calls[1][3]!(new Error()));
    expect(initial).toHaveBeenCalledOnce();
    expect(result.current.ready).toBe(true);
    expect(result.current.image).toBeUndefined();
    const old = result.current.texture;
    const dispose = vi.spyOn(old, 'dispose');
    const repaint = vi.fn(draw);
    rerender(repaint);
    expect(repaint).toHaveBeenCalledOnce();
    expect(result.current.texture).not.toBe(old);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('ignores a late load and replaces generated art when a new URL arrives', () => {
    const load = mockImages();
    const { result, rerender } = renderHook(
      (url: string | null) => useArtTexture(url, draw),
      { initialProps: 'old.png' as string | null }
    );
    rerender(null);
    const generated = result.current.texture;
    const late = new THREE.Texture(new Image());
    const dispose = vi.spyOn(late, 'dispose');
    act(() => load.mock.calls[0][1]!(late));
    expect(result.current.texture).toBe(generated);
    expect(dispose).toHaveBeenCalledOnce();
    rerender('new.png');
    expect(result.current.ready).toBe(false);
    const current = new THREE.Texture(new Image());
    act(() => load.mock.calls[1][1]!(current));
    expect(result.current.texture).toBe(current);
    expect(result.current.ready).toBe(true);
  });
});
