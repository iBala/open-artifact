/**
 * What a reader sees on a public link whose owner asked readers to verify their
 * email. Two steps, as at sign-in: an address, then the six-digit code sent to
 * it. Nothing of the doc has been sent yet; the page behind the card is a
 * made-up outline, blurred, so it shows the shape of what is coming and none of
 * its words.
 */

import { useState } from 'react';
import { endpoints, ApiError, type ReaderGate as Gate } from '../../api.js';
import { Button, TextInput, ErrorNote } from '../primitives.js';
import { CodeInput } from '../CodeInput.js';

export function ReaderGate({ slug, gate, onVerified }: { slug: string; gate: Gate; onVerified: () => void }) {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [resent, setResent] = useState(false);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      await endpoints.requestReaderCode(slug, email.trim());
      setStep('code');
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(code: string) {
    setBusy(true);
    setProblem(null);
    try {
      await endpoints.verifyReader(slug, email.trim(), code);
      onVerified();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That code did not work.');
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-dvh flex-col bg-canvas">
      <FakePage />

      <div className="absolute inset-0 grid place-items-center px-4">
        <div className="oa-fade w-full max-w-[400px] rounded-[12px] border border-line bg-surface p-7 shadow-[0_12px_40px_-12px_rgba(15,23,42,0.25)]">
          <div className="mb-4 grid size-10 place-items-center rounded-full bg-accent/10 text-accent" aria-hidden="true">
            <LockMark />
          </div>
          <h1 className="text-[17px] font-semibold leading-snug text-ink">{gate.title}</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">
            {gate.ownerName ? `${gate.ownerName} asks` : 'The owner asks'} readers to confirm their
            email before opening this doc.
          </p>

          <div className="mt-5">
            {step === 'email' ? (
              <form onSubmit={(event) => void sendCode(event)} className="flex flex-col gap-2.5">
                <TextInput
                  type="email"
                  autoFocus
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@company.com"
                  aria-label="Your email address"
                  disabled={busy}
                />
                {gate.domains.length > 0 && !problem && (
                  <p className="text-[12px] text-ink-3">
                    Only {listDomains(gate.domains)} addresses can open this.
                  </p>
                )}
                <Button type="submit" tone="primary" busy={busy} disabled={!email.trim()}>
                  Email me a code
                </Button>
              </form>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-[12.5px] leading-relaxed text-ink-2">
                  A six-digit code is on its way to <span className="font-medium text-ink">{email}</span>. It
                  expires in 10 minutes.
                </p>
                <CodeInput onComplete={verify} disabled={busy} />
                <div className="flex items-center justify-between text-[12px]">
                  <button
                    type="button"
                    className="text-ink-3 transition-colors hover:text-ink"
                    onClick={() => {
                      setStep('email');
                      setProblem(null);
                      setResent(false);
                    }}
                  >
                    Use a different address
                  </button>
                  <button
                    type="button"
                    disabled={resent}
                    className="text-ink-3 transition-colors hover:text-ink disabled:opacity-50"
                    onClick={() => {
                      setResent(true);
                      void sendCode();
                    }}
                  >
                    {resent ? 'Sent again' : 'Resend'}
                  </button>
                </div>
              </div>
            )}
            {problem && (
              <div className="mt-3">
                <ErrorNote>{problem}</ErrorNote>
              </div>
            )}
          </div>

          <p className="mt-5 border-t border-line pt-4 text-[12px] leading-relaxed text-ink-3">
            The owner can see who opened this doc and when.
          </p>
        </div>
      </div>
    </div>
  );
}

function listDomains(domains: string[]): string {
  if (domains.length === 1) return domains[0]!;
  return `${domains.slice(0, -1).join(', ')} and ${domains[domains.length - 1]}`;
}

/** Grey bars in the shape of a doc. Made up, so blurring it hides nothing real. */
function FakePage() {
  const widths = [92, 100, 86, 0, 100, 96, 72, 0, 100, 90, 98, 64, 0, 100, 94, 80];
  return (
    <div aria-hidden="true" className="pointer-events-none mx-auto w-full max-w-[720px] select-none px-6 pt-24 blur-[6px]">
      <div className="h-8 w-[58%] rounded-md bg-ink/15" />
      <div className="mt-3 h-3 w-[30%] rounded bg-ink/10" />
      <div className="mt-10 flex flex-col gap-3">
        {widths.map((width, index) =>
          width === 0 ? (
            <div key={index} className="mt-4 h-5 w-[38%] rounded bg-ink/15" />
          ) : (
            <div key={index} className="h-3 rounded bg-ink/10" style={{ width: `${width}%` }} />
          ),
        )}
      </div>
    </div>
  );
}

function LockMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="4" y="9" width="12" height="8" rx="2" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" strokeLinecap="round" />
    </svg>
  );
}
