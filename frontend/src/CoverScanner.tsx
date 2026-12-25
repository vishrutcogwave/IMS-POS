import { useEffect, useRef, useState } from 'react';

export function CoverScanner({ onRead, onClose }: { onRead: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const latest = useRef(onRead);
  latest.current = onRead;
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | undefined;
    const player = video.current!;
    function stop() {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      player.srcObject = null;
    }
    function fail() {
      stop();
      setError('Camera unavailable. Allow camera access or enter the pass number manually.');
    }
    async function start() {
      try {
        const { default: decode } = await import('jsqr');
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 } }, audio: false
        });
        if (stopped) return stop();
        player.srcObject = stream;
        await player.play();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        function scan() {
          if (stopped) return;
          try {
            if (player.videoWidth && player.videoHeight) {
              const scale = Math.min(1, 960 / Math.max(player.videoWidth, player.videoHeight));
              canvas.width = Math.round(player.videoWidth * scale);
              canvas.height = Math.round(player.videoHeight * scale);
              const { width, height } = canvas;
              ctx.drawImage(player, 0, 0, width, height);
              const result = decode(ctx.getImageData(0, 0, width, height).data, width, height);
              if (result) {
                if (/^CP-[A-F0-9]{16}$/.test(result.data)) {
                  stop();
                  latest.current(result.data);
                  return;
                }
                setError('Use a Cover pass QR, not a table or payment QR.');
              }
            }
            timer = window.setTimeout(scan, 220);
          } catch { fail(); }
        }
        scan();
      } catch { if (!stopped) fail(); }
    }
    void start();
    document.addEventListener('visibilitychange', fail);
    return () => { document.removeEventListener('visibilitychange', fail); stop(); };
  }, []);
  return <div className="cover-scanner">
    <video ref={video} muted playsInline aria-label="Cover pass camera" />
    <p role="status">{error || 'Point the camera at one Cover pass QR.'}</p>
    <button type="button" onClick={onClose}>Close camera</button>
  </div>;
}
