/** Plyr supplies audio controls; the adapter owns only source and lifetime. */
import { useEffect, useRef } from 'react';
import { stopNavigationEventsPropagation } from 'yet-another-react-lightbox';
// @ts-ignore Plyr 3.8.4's declaration mixes export= and export default; its ESM default is verified in Electron.
import Plyr from 'plyr';
import icons from '../../assets/plyr.svg?url';
import 'plyr/dist/plyr.css';
export default function AudioPreview({
  url,
  mimeType,
  label,
}: {
  url: string;
  mimeType: string;
  label: string;
}): JSX.Element {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = element.current;
    if (!host) return;
    // Plyr wraps the media node and restores a clone on destroy. Own that small
    // DOM subtree imperatively so React's effect replay/source changes cannot
    // reuse a detached node or leave the restored clone loading old media.
    const audio = document.createElement('audio'),
      source = document.createElement('source');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.setAttribute('aria-label', label);
    source.src = url;
    source.type = mimeType;
    audio.append(source);
    host.append(audio);
    const player = new Plyr(audio, {
      autoplay: false,
      iconUrl: icons,
      loadSprite: true,
      blankVideo: 'data:video/mp4;base64,',
      storage: { enabled: false },
      keyboard: { focused: true, global: false },
      controls: ['play', 'progress', 'current-time', 'duration', 'mute', 'volume'],
      tooltips: { controls: true, seek: true },
    });
    return () => {
      player.pause();
      player.destroy();
      for (const media of new Set([audio, ...host.querySelectorAll('audio')])) {
        media.pause();
        media.removeAttribute('src');
        media.querySelectorAll('source').forEach((source) => source.removeAttribute('src'));
        media.load();
      }
      host.replaceChildren();
    };
  }, [url, mimeType, label]);
  return <div className="content-media__audio" ref={element} {...stopNavigationEventsPropagation()} />;
}
