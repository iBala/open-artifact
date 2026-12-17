/**
 * The server's AI, for admins: the key, the model and the limits. People who
 * are not admins never see this; for them AI is simply there or not.
 */

import { useEffect, useState } from 'react';
import { endpoints, ApiError, type AiSettingsView } from '../api.js';
import { Button, ErrorNote, TextInput } from './primitives.js';
import { forgetAiStatus } from '../doc/collab/useAiStatus.js';

export function AiSettings() {
  const [settings, setSettings] = useState<AiSettingsView | null>(null);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [daily, setDaily] = useState('');
  const [monthly, setMonthly] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const show = (view: AiSettingsView) => {
    setSettings(view);
    setModel(view.model);
    setDaily(String(view.userDailyLimit));
    setMonthly(String(view.instanceMonthlyLimit));
  };

  useEffect(() => {
    endpoints.aiSettings().then(show, () => setSettings(null));
  }, []);

  if (!settings) return null;

  const save = async (change: Parameters<typeof endpoints.saveAiSettings>[0]) => {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      show(await endpoints.saveAiSettings(change));
      setKey('');
      setSaved(true);
      forgetAiStatus();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-7">
      <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-3">AI</h2>
      <p className="mb-3 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-3">
        Powers @AI in comments, Ask AI in docs and filling in templates, for everybody on this instance.{' '}
        {settings.hasKey
          ? settings.keyFromEnvironment
            ? `On, with the key from ANTHROPIC_API_KEY (${settings.keyHint}).`
            : `On, with the key ending ${settings.keyHint?.slice(1)}.`
          : 'Off until an Anthropic API key is set.'}
      </p>

      <form
        className="grid max-w-[520px] grid-cols-[160px_1fr] items-center gap-x-3 gap-y-2.5 text-[12.5px]"
        onSubmit={(event) => {
          event.preventDefault();
          const limit = (value: string) => Number.parseInt(value, 10);
          void save({
            ...(key.trim() ? { apiKey: key.trim() } : {}),
            model: model.trim(),
            userDailyLimit: limit(daily),
            instanceMonthlyLimit: limit(monthly),
          });
        }}
      >
        <label htmlFor="ai-key" className="text-ink-2">
          Anthropic API key
        </label>
        <TextInput
          id="ai-key"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder={settings.hasKey ? 'Leave empty to keep the current key' : 'sk-ant-…'}
        />
        <label htmlFor="ai-model" className="text-ink-2">
          Model
        </label>
        <TextInput id="ai-model" value={model} onChange={(event) => setModel(event.target.value)} />
        <label htmlFor="ai-daily" className="text-ink-2">
          Uses per person per day
        </label>
        <TextInput id="ai-daily" inputMode="numeric" value={daily} onChange={(event) => setDaily(event.target.value)} />
        <label htmlFor="ai-monthly" className="text-ink-2">
          Uses for everyone per month
        </label>
        <TextInput
          id="ai-monthly"
          inputMode="numeric"
          value={monthly}
          onChange={(event) => setMonthly(event.target.value)}
        />
        <span />
        <div className="flex items-center gap-2">
          <Button size="sm" tone="primary" busy={busy} type="submit">
            Save
          </Button>
          {settings.hasKey && !settings.keyFromEnvironment && (
            <Button size="sm" tone="ghost" type="button" disabled={busy} onClick={() => void save({ apiKey: null })}>
              Remove key
            </Button>
          )}
          {saved && <span className="text-ink-3">Saved.</span>}
        </div>
      </form>
      {problem && (
        <div className="mt-2 max-w-[520px]">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}
    </section>
  );
}
