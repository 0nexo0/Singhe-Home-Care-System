// frontend/src/utils/notificationSound.js
//
// Shared two-tone notification chime.
//
// This logic was duplicated in useWebSocket.js and Visits.jsx, and both
// copies constructed `new AudioContext()` on every single call without
// ever closing it. Browsers cap concurrent AudioContexts per document
// (Chrome allows ~6), so after a handful of new-record notifications the
// constructor started throwing and the chime silently stopped working for
// the rest of the session -- and each leaked context kept an audio thread
// alive. One lazily-created, reused context fixes both.

let audioContext = null;

const getAudioContext = () => {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;

  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new Ctor();
  }
  return audioContext;
};

const tone = (ctx, { frequency, startAt, duration, gain }) => {
  const oscillator = ctx.createOscillator();
  const gainNode = ctx.createGain();

  oscillator.connect(gainNode);
  gainNode.connect(ctx.destination);

  oscillator.type = 'sine';
  oscillator.frequency.value = frequency;
  gainNode.gain.value = gain;
  gainNode.gain.exponentialRampToValueAtTime(0.001, startAt + duration);

  oscillator.start(startAt);
  oscillator.stop(startAt + duration);

  // Release this tone's nodes once it has finished, instead of leaving
  // them attached to the (now long-lived) destination graph.
  oscillator.onended = () => {
    try {
      oscillator.disconnect();
      gainNode.disconnect();
    } catch {
      /* already torn down */
    }
  };
};

export const playNotificationSound = () => {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    // Autoplay policies suspend the context until a user gesture; resume
    // is a no-op when it is already running.
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    // Both tones are scheduled up front on the audio clock. The old code
    // scheduled the second one from a setTimeout and then read
    // `audioContext.currentTime` again inside it, so the two tones drifted
    // relative to each other depending on main-thread load.
    tone(ctx, { frequency: 800, startAt: now, duration: 0.2, gain: 0.3 });
    tone(ctx, { frequency: 1000, startAt: now + 0.15, duration: 0.2, gain: 0.2 });
  } catch {
    console.log('Audio notification not supported');
  }
};

export default playNotificationSound;
