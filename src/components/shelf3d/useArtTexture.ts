import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';

export function makePlainCanvas(color = '#4a3f34'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

/** Only the URL drives network requests. A new neighbor can change the
 *  fallback colors without retrying a failed URL or replacing a real image. */
export function useArtTexture(
  url: string | null,
  makeFallback: () => HTMLCanvasElement,
  makePreview: () => HTMLCanvasElement = makePlainCanvas
) {
  const [result, setResult] = useState<{
    url: string;
    texture: THREE.Texture | null;
  }>();

  useEffect(() => {
    setResult(undefined);
    if (!url) return;
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const apply = (texture: THREE.Texture) => {
      if (cancelled) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      setResult({ url, texture });
    };
    loader.load(url, apply, undefined, () => {
      if (cancelled) return;
      // Retry once past a cached response lacking CORS headers.
      const bust = url + (url.includes('?') ? '&' : '?') + 'cors=1';
      loader.load(bust, apply, undefined, () => {
        if (!cancelled) setResult({ url, texture: null });
      });
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  // undefined while pending, null for missing or failed images.
  const remote = !url ? null : result?.url === url ? result.texture : undefined;
  const draw = remote === null ? makeFallback : makePreview;
  const texture = useMemo(() => {
    if (remote) return remote;
    const tex = new THREE.CanvasTexture(draw());
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, [remote, draw]);
  useEffect(() => () => texture.dispose(), [texture]);

  return {
    texture,
    ready: remote !== undefined,
    image: remote?.image as HTMLImageElement | undefined,
  };
}
