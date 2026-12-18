/**
 * Webhooks for the current workspace, for its admins: where events go, and
 * what happened to each delivery.
 */

import { useEffect, useState } from 'react';
import {
  endpoints,
  ApiError,
  WEBHOOK_EVENTS,
  type WebhookDeliveryView,
  type WebhookEndpointView,
  type WorkspaceView,
} from '../api.js';
import { Button, ErrorNote, TextInput, Badge, RelativeTime } from './primitives.js';
import { Switch } from './share/ProtectedLink.js';

const HEADING = 'mb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-3';

export function WebhookSettings() {
  const [workspace, setWorkspace] = useState<WorkspaceView | null>(null);

  useEffect(() => {
    endpoints.workspaces().then(
      (listing) => setWorkspace(listing.workspaces.find((one) => one.id === listing.current) ?? null),
      () => setWorkspace(null),
    );
  }, []);

  if (!workspace || workspace.role !== 'admin') return null;
  return <Webhooks workspace={workspace} />;
}

function Webhooks({ workspace }: { workspace: WorkspaceView }) {
  const [hooks, setHooks] = useState<WebhookEndpointView[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryView[]>([]);
  const [secret, setSecret] = useState<{ url: string; value: string } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = () => {
    endpoints.webhooks(workspace.id).then((answer) => setHooks(answer.endpoints), () => setHooks([]));
    endpoints
      .webhookDeliveries(workspace.id, { limit: 50 })
      .then((answer) => setDeliveries(answer.deliveries), () => setDeliveries([]));
  };

  useEffect(load, [workspace.id]);

  const act = async (id: string, action: () => Promise<unknown>) => {
    setWorking(id);
    setProblem(null);
    try {
      await action();
      load();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
    } finally {
      setWorking(null);
    }
  };

  const urlOf = (endpointId: string) => hooks.find((hook) => hook.id === endpointId)?.url ?? endpointId;

  return (
    <section className="mt-7">
      <h2 className={HEADING}>Webhooks</h2>
      <p className="mb-3 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-3">
        Events in {workspace.name}, posted to your URLs and signed with each endpoint’s secret.
      </p>

      {secret && (
        <div className="mb-3 max-w-[640px] rounded-[--radius] border border-line bg-sunken p-2.5 text-[12.5px]">
          <p className="m-0 text-ink">
            Signing secret for {secret.url}. Copy it now; it is not shown again.
          </p>
          <div className="mt-1.5 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all font-mono text-[12px] text-ink">{secret.value}</code>
            <Button size="sm" onClick={() => void navigator.clipboard.writeText(secret.value)}>
              Copy
            </Button>
            <Button size="sm" tone="ghost" onClick={() => setSecret(null)}>
              Done
            </Button>
          </div>
        </div>
      )}

      {hooks.length === 0 ? (
        <p className="mb-3 text-[12.5px] text-ink-3">No webhook endpoint yet.</p>
      ) : (
        <ul className="mb-4 flex max-w-[640px] flex-col">
          {hooks.map((hook) => (
            <li key={hook.id} className="flex items-start gap-2.5 border-b border-line py-2 text-[12.5px]">
              <Switch
                checked={hook.active}
                disabled={working === hook.id}
                label={`${hook.url} active`}
                onChange={(active) =>
                  void act(hook.id, () => endpoints.updateWebhook(workspace.id, hook.id, { active }))
                }
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[12px] text-ink">{hook.url}</span>
                <span className="block truncate text-ink-3">
                  {hook.events.includes('*') ? 'All events' : hook.events.join(', ')}
                  {hook.description ? ` · ${hook.description}` : ''}
                  {hook.hostId ? ` · host ${hook.hostId}` : ''}
                </span>
              </span>
              <Button
                size="sm"
                tone="ghost"
                disabled={working === hook.id}
                onClick={() =>
                  void act(hook.id, async () => {
                    const rotated = await endpoints.rotateWebhookSecret(workspace.id, hook.id);
                    setSecret({ url: rotated.endpoint.url, value: rotated.secret });
                  })
                }
              >
                Rotate secret
              </Button>
              <Button
                size="sm"
                tone="ghost"
                disabled={working === hook.id}
                onClick={() => {
                  if (window.confirm(`Stop sending events to ${hook.url}?`)) {
                    void act(hook.id, () => endpoints.deleteWebhook(workspace.id, hook.id));
                  }
                }}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}

      <NewWebhook
        workspaceId={workspace.id}
        onCreated={(url, value) => {
          setSecret({ url, value });
          load();
        }}
      />

      {problem && (
        <div className="mt-2 max-w-[640px]">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}

      <div className="mt-5 flex max-w-[640px] items-center">
        <h3 className={`${HEADING} flex-1`}>Recent deliveries</h3>
        <Button size="sm" tone="ghost" onClick={load}>
          Refresh
        </Button>
      </div>
      {deliveries.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">Nothing delivered yet.</p>
      ) : (
        <ul className="flex max-w-[640px] flex-col">
          {deliveries.map((delivery) => (
            <li key={delivery.id} className="flex items-start gap-2 border-b border-line py-1.5 text-[12.5px]">
              <Badge tone={delivery.status === 'delivered' ? 'accent' : delivery.status === 'failed' ? 'warn' : 'neutral'}>
                {delivery.status}
              </Badge>
              <span className="min-w-0 flex-1">
                <span className="block text-ink">
                  <span className="font-mono text-[12px]">{delivery.eventType}</span>
                  <span className="text-ink-3"> → {urlOf(delivery.endpointId)}</span>
                </span>
                <span className="block truncate text-ink-3">
                  {delivery.attempts} {delivery.attempts === 1 ? 'attempt' : 'attempts'}
                  {delivery.lastStatus !== null ? ` · HTTP ${delivery.lastStatus}` : ''}
                  {delivery.lastError ? ` · ${delivery.lastError}` : ''}
                  {' · '}
                  <RelativeTime iso={delivery.deliveredAt ?? delivery.createdAt} />
                </span>
              </span>
              {delivery.status !== 'delivered' && (
                <Button
                  size="sm"
                  tone="ghost"
                  busy={working === delivery.id}
                  onClick={() =>
                    void act(delivery.id, () => endpoints.retryWebhookDelivery(workspace.id, delivery.id))
                  }
                >
                  Retry
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NewWebhook({ workspaceId, onCreated }: { workspaceId: string; onCreated: (url: string, secret: string) => void }) {
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['*']);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const all = events.includes('*');
  const toggle = (event: string, on: boolean) => {
    if (event === '*') return setEvents(on ? ['*'] : []);
    const rest = events.filter((one) => one !== '*' && one !== event);
    setEvents(on ? [...rest, event] : rest);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const created = await endpoints.createWebhook(workspaceId, {
        url: url.trim(),
        events: events.length > 0 ? events : ['*'],
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      setUrl('');
      setDescription('');
      setEvents(['*']);
      onCreated(created.endpoint.url, created.secret);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid max-w-[640px] grid-cols-[160px_1fr] items-start gap-x-3 gap-y-2.5 text-[12.5px]"
      onSubmit={(event) => void submit(event)}
    >
      <label htmlFor="webhook-url" className="pt-1.5 text-ink-2">
        Endpoint URL
      </label>
      <TextInput
        id="webhook-url"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://example.com/hooks/open-artifact"
      />
      <span className="pt-0.5 text-ink-2">Events</span>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <label className="flex items-center gap-2 text-ink">
          <input type="checkbox" checked={all} onChange={(event) => toggle('*', event.target.checked)} />
          All events
        </label>
        {WEBHOOK_EVENTS.map((name) => (
          <label key={name} className="flex items-center gap-2 font-mono text-[12px] text-ink">
            <input
              type="checkbox"
              checked={all || events.includes(name)}
              disabled={all}
              onChange={(event) => toggle(name, event.target.checked)}
            />
            {name}
          </label>
        ))}
      </div>
      <label htmlFor="webhook-description" className="pt-1.5 text-ink-2">
        Description
      </label>
      <TextInput
        id="webhook-description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="Optional"
      />
      <span />
      <div>
        <Button size="sm" tone="primary" busy={busy} type="submit" disabled={!url.trim()}>
          Add endpoint
        </Button>
      </div>
      {problem && (
        <div className="col-span-2">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}
    </form>
  );
}
