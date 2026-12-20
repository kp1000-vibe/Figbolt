'use client';

import { shellBusiness } from '@/lib/business-shell';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Field, Select, Textarea } from '@/components/ui/primitives';
import { Modal, Spinner, useToast } from '@/components/ui/feedback';
import { saveVoiceMemoAction } from '@/app/(app)/meetings/actions';
import { cn } from '@/lib/utils';

/**
 * Record a voice memo, or record a meeting as it happens.
 *
 * Talk, read what was heard, fix anything that is wrong, save. The text is
 * what gets stored, so the person always sees it before it reaches the CRM.
 *
 * How the words are captured depends on the device:
 *   speech   the browser turns speech into text as you talk (Chrome, Edge, Safari)
 *   audio    the clip is recorded and transcribed by the workspace's own
 *            transcription service (the Android app, Firefox), when one is set up
 *   none     neither is available: type, or use the keyboard's microphone
 */

type Mode = 'speech' | 'audio' | 'none';

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

/** Stop on its own before the clip outgrows what one upload can carry. */
const MAX_AUDIO_SECONDS = 15 * 60;

export function VoiceMemoButton({
  accountId,
  accountName,
  meetingId,
  accounts,
  canTranscribeAudio,
  label,
  variant = 'secondary',
  size,
  initialText,
  defaultOpen = false,
}: {
  /** File the memo under this account. */
  accountId?: string;
  accountName?: string;
  /** Record this meeting: the words become its transcript. */
  meetingId?: string;
  /** Offer a choice of account when neither of the above is set. */
  accounts?: { id: string; name: string }[];
  /** The workspace has a transcription service for recorded audio. */
  canTranscribeAudio: boolean;
  label?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm';
  /** Text to start from, e.g. something shared into the app. */
  initialText?: string;
  /** Open straight away (a home-screen shortcut or a share). */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>
        <MicIcon />
        {label ?? (meetingId ? `Record this ${shellBusiness().terms.meeting.toLowerCase()}` : 'Voice memo')}
      </Button>
      {open && (
        <VoiceMemoModal
          onClose={() => setOpen(false)}
          accountId={accountId}
          accountName={accountName}
          meetingId={meetingId}
          accounts={accounts}
          canTranscribeAudio={canTranscribeAudio}
          initialText={initialText}
        />
      )}
    </>
  );
}

function VoiceMemoModal({
  onClose,
  accountId,
  accountName,
  meetingId,
  accounts,
  canTranscribeAudio,
  initialText,
}: {
  onClose: () => void;
  accountId?: string;
  accountName?: string;
  meetingId?: string;
  accounts?: { id: string; name: string }[];
  canTranscribeAudio: boolean;
  initialText?: string;
}) {
  const router = useRouter();
  const { toast } = useToast();

  const [mode, setMode] = React.useState<Mode>('none');
  const [text, setText] = React.useState(initialText ?? '');
  const [interim, setInterim] = React.useState('');
  const [recording, setRecording] = React.useState(false);
  const [busy, setBusy] = React.useState<'transcribing' | 'saving' | null>(null);
  const [seconds, setSeconds] = React.useState(0);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [chosen, setChosen] = React.useState('');

  const recognition = React.useRef<Recognition | null>(null);
  const wantListening = React.useRef(false);
  const recorder = React.useRef<MediaRecorder | null>(null);
  const stream = React.useRef<MediaStream | null>(null);

  React.useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    if (w.SpeechRecognition || w.webkitSpeechRecognition) setMode('speech');
    else if (canTranscribeAudio && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices)) setMode('audio');
    else setMode('none');
  }, [canTranscribeAudio]);

  React.useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  const append = React.useCallback((piece: string) => {
    const clean = piece.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${clean}` : clean));
  }, []);

  const release = React.useCallback(() => {
    wantListening.current = false;
    try {
      recognition.current?.stop();
    } catch {
      // already stopped
    }
    recognition.current = null;
    if (recorder.current && recorder.current.state !== 'inactive') {
      recorder.current.onstop = null;
      recorder.current.stop();
    }
    recorder.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  // Never leave the microphone open behind a closed dialog.
  React.useEffect(() => release, [release]);

  const micProblem = (error: string) =>
    /not-allowed|NotAllowed|service-not-allowed|Permission/i.test(error)
      ? 'The microphone is blocked. Allow it for this site in your browser, then try again.'
      : /audio-capture|NotFound/i.test(error)
        ? 'No microphone was found on this device.'
        : 'Recording stopped unexpectedly. What was heard so far is kept below.';

  const startSpeech = () => {
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    rec.onresult = (event) => {
      let pending = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const said = result[0]?.transcript ?? '';
        if (result.isFinal) append(said);
        else pending += said;
      }
      setInterim(pending);
    };
    rec.onerror = (event) => {
      // Silence is not a failure; the browser simply pauses and is restarted.
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      wantListening.current = false;
      setProblem(micProblem(event.error));
    };
    rec.onend = () => {
      setInterim('');
      // Browsers end a session after a pause. Carry on until the person stops.
      if (wantListening.current) {
        try {
          rec.start();
          return;
        } catch {
          // fall through and show as stopped
        }
      }
      setRecording(false);
    };
    recognition.current = rec;
    wantListening.current = true;
    rec.start();
    setRecording(true);
  };

  const startAudio = async () => {
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setProblem(micProblem((err as Error).name));
      return;
    }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream.current, { audioBitsPerSecond: 24_000 });
    rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
    rec.onstop = async () => {
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
      setRecording(false);
      const clip = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      if (clip.size === 0) return;
      setBusy('transcribing');
      try {
        const res = await fetch('/api/voice-memo/transcribe', {
          method: 'POST',
          headers: { 'content-type': clip.type },
          body: clip,
        });
        const json = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
        if (res.ok && json.text) append(json.text);
        else setProblem(json.error ?? 'Could not transcribe that recording.');
      } catch {
        setProblem('Could not reach the server to transcribe that recording.');
      } finally {
        setBusy(null);
      }
    };
    recorder.current = rec;
    rec.start();
    setRecording(true);
  };

  const start = () => {
    setProblem(null);
    setSeconds(0);
    if (mode === 'speech') startSpeech();
    else if (mode === 'audio') void startAudio();
  };

  const stop = React.useCallback(() => {
    wantListening.current = false;
    if (recognition.current) {
      try {
        recognition.current.stop();
      } catch {
        setRecording(false);
      }
    }
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
  }, []);

  React.useEffect(() => {
    if (recording && mode === 'audio' && seconds >= MAX_AUDIO_SECONDS) stop();
  }, [recording, mode, seconds, stop]);

  const save = async () => {
    setBusy('saving');
    const result = await saveVoiceMemoAction({
      text,
      ...(meetingId ? { meetingId } : {}),
      ...(!meetingId && (accountId || chosen) ? { accountId: accountId ?? chosen } : {}),
    });
    setBusy(null);
    toast({
      tone: result.ok ? 'success' : 'error',
      title: result.ok ? (meetingId ? `${shellBusiness().terms.meeting} recorded` : 'Memo saved') : 'Could not save',
      description: result.message,
    });
    if (!result.ok) return;
    onClose();
    // On an account or meeting page the result shows up right there; from
    // anywhere else, go to the memo so it can be filed or checked.
    if (accountId || meetingId) router.refresh();
    else if (result.meetingId) router.push(`/meetings/${result.meetingId}`);
  };

  const ready = text.trim().length >= 20;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={meetingId ? `Record this ${shellBusiness().terms.meeting.toLowerCase()}` : accountName ? `Voice memo for ${accountName}` : 'Voice memo'}
      description={
        meetingId
          ? 'Leave this open while you talk. The words become the transcript, and Figbolt updates the customer from them.'
          : 'Say what happened: who you spoke to, what they want, what you promised. Figbolt updates the customer from it.'
      }
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy === 'saving'}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={save} disabled={!ready || recording || busy !== null}>
            {busy === 'saving' && <Spinner className="size-3" />}
            {busy === 'saving' ? 'Saving…' : 'Save and update'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {mode !== 'none' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant={recording ? 'outlineDanger' : 'primary'}
              onClick={recording ? stop : start}
              disabled={busy !== null}
              aria-pressed={recording}
            >
              {recording ? <StopIcon /> : <MicIcon />}
              {recording ? 'Stop' : text.trim() ? 'Record more' : 'Start recording'}
            </Button>
            <p className="flex items-center gap-2 text-xs text-text-muted" aria-live="polite">
              {recording && <span className="size-2 animate-pulse rounded-full bg-danger" aria-hidden />}
              {recording
                ? `Listening… ${clock}`
                : busy === 'transcribing'
                  ? 'Turning the recording into text…'
                  : mode === 'speech'
                    ? 'Your browser turns speech into text as you talk.'
                    : 'The recording is transcribed when you stop. The audio is not kept.'}
            </p>
          </div>
        ) : (
          <p className="rounded-[var(--radius-sm)] border border-border bg-bg-subtle px-3 py-2 text-xs text-text-muted text-pretty">
            This device cannot record here. Type the memo below, or tap the microphone on your
            keyboard to dictate it.
          </p>
        )}

        {problem && (
          <p role="alert" className="rounded-[var(--radius-sm)] border border-danger/35 bg-danger-subtle px-3 py-2 text-xs text-danger-text">
            {problem}
          </p>
        )}

        <Field label="What was said" hint="Read it through and fix anything that was misheard before saving.">
          <Textarea
            rows={9}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Just met Dana Whitfield, the operations director at Acme. She wants a pilot for twenty people and needs the proposal by Friday…"
            className={cn(recording && 'border-danger/40')}
          />
        </Field>
        {interim && <p className="-mt-2 text-xs italic text-text-subtle">{interim}</p>}

        {!meetingId && !accountId && accounts && accounts.length > 0 && (
          <Field label="Customer" hint="Leave it to Figbolt and it will match the company and people you mention.">
            <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Work it out from what I say</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor" aria-hidden>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}
