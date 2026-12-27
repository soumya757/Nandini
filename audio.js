/*
 * Background audio streamer:
 * Starts playback as soon as the init header + first 6s chunk arrive (~96 KB),
 * then downloads remaining chunks sequentially one by one in the background.
 * Falls back to audio/track.mp3 if MediaSource is unavailable or over file://.
 */
(() => {
  "use strict";

  const INIT_URL = "audio/init.mp4";
  const CHUNK_COUNT = 31;
  const chunkUrl = (i) => `audio/chunk-${String(i).padStart(3, "0")}.m4s`;
  const FALLBACK_URL = "audio/track.mp3";
  const MIME = 'audio/mp4; codecs="mp4a.40.2"';

  const audio = document.getElementById("bgm");
  const btn = document.getElementById("audio-toggle");
  if (!audio) return;

  let userPaused = false;
  let waitingInteraction = false;

  function updateButton() {
    if (!btn) return;
    btn.hidden = false;
    if (!audio.paused) {
      btn.textContent = "♪ Sound On";
      btn.setAttribute("aria-pressed", "true");
    } else if (waitingInteraction && !userPaused) {
      btn.textContent = "♪ Tap for sound";
      btn.setAttribute("aria-pressed", "false");
    } else {
      btn.textContent = "♪ Sound Off";
      btn.setAttribute("aria-pressed", "false");
    }
  }

  async function tryPlay() {
    if (userPaused || !audio.paused) {
      updateButton();
      return;
    }
    try {
      await audio.play();
      waitingInteraction = false;
    } catch (err) {
      if (err && err.name === "NotAllowedError") {
        waitingInteraction = true;
      }
    }
    updateButton();
  }

  function unlockOnInteraction(e) {
    if (userPaused || !waitingInteraction) return;
    if (e.target && e.target.closest && e.target.closest("#audio-toggle")) return;
    tryPlay();
  }

  ["pointerdown", "click", "touchend", "touchstart", "keydown"].forEach((evt) => {
    window.addEventListener(evt, unlockOnInteraction, { passive: true });
  });

  function toggleAudio() {
    if (audio.paused) {
      userPaused = false;
      tryPlay();
    } else {
      userPaused = true;
      waitingInteraction = false;
      audio.pause();
      updateButton();
    }
  }

  if (btn) btn.addEventListener("click", toggleAudio);
  window.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "m") toggleAudio();
  });

  audio.addEventListener("play", updateButton);
  audio.addEventListener("pause", updateButton);
  audio.addEventListener("ended", () => {
    if (!userPaused) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
    }
  });

  function useFallback() {
    audio.src = FALLBACK_URL;
    audio.load();
    tryPlay();
  }

  async function streamSequentially() {
    const MSE = window.MediaSource || window.ManagedMediaSource;
    if (!MSE || !MSE.isTypeSupported(MIME) || location.protocol === "file:") {
      useFallback();
      return;
    }

    const fetchBuffer = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.arrayBuffer();
    };

    // Start downloading init header + first chunk right away without waiting for sourceopen.
    const initPromise = fetchBuffer(INIT_URL);
    const firstChunkPromise = initPromise.then(() => fetchBuffer(chunkUrl(1)));

    const ms = new MSE();
    if (window.ManagedMediaSource && ms instanceof window.ManagedMediaSource) {
      audio.disableRemotePlayback = true;
    }
    const objectUrl = URL.createObjectURL(ms);
    audio.src = objectUrl;

    ms.addEventListener("sourceopen", async () => {
      try {
        const sb = ms.addSourceBuffer(MIME);
        const append = (buf) =>
          new Promise((resolve, reject) => {
            const onEnd = () => { cleanup(); resolve(); };
            const onErr = (e) => { cleanup(); reject(e); };
            const cleanup = () => {
              sb.removeEventListener("updateend", onEnd);
              sb.removeEventListener("error", onErr);
            };
            sb.addEventListener("updateend", onEnd);
            sb.addEventListener("error", onErr);
            sb.appendBuffer(buf);
          });

        // Append init + chunk 1 and start playing immediately without waiting for chunks 2..31.
        await append(await initPromise);
        await append(await firstChunkPromise);
        tryPlay();

        // Download remaining chunks sequentially one by one in the background.
        for (let i = 2; i <= CHUNK_COUNT; i++) {
          if (ms.readyState !== "open") break;
          const buf = await fetchBuffer(chunkUrl(i));
          if (ms.readyState !== "open") break;
          await append(buf);
        }

        if (ms.readyState === "open") ms.endOfStream();
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        useFallback();
      }
    }, { once: true });
  }

  streamSequentially();
})();
