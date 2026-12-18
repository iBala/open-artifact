/**
 * Host apps, for instance admins: the products that sign people in to Open
 * Artifact and embed it. Plus this instance's own signing keys, which hosts
 * verify launch replies against.
 */

import { useEffect, useState } from 'react';
import { endpoints, ApiError, type HostRegistry, type HostView, type SigningKeyView } from '../api.js';
import { Button, ErrorNote, TextInput, Badge, RelativeTime } from './primitives.js';
import { Switch } from './share/ProtectedLink.js';
import { parseLines, parseRoleMap } from './host-form.js';

const HEADING = 'mb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-3';
const TEXTAREA =
  'w-full rounded-[--radius] border border-line bg-surface px-2 py-1.5 font-mono text-[12px] text-ink hover:border-ink-3 focus:border-accent';

export function HostSettings() {
  const [registry, setRegistry] = useState<HostRegistry | null>(null);
  const [keys, setKeys] = useState<SigningKeyView[]>([]);
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = () => {
    endpoints.hosts().then(setRegistry, () => setRegistry(null));
    endpoints.signingKeys().then((answer) => setKeys(answer.keys), () => setKeys([]));
  };

  useEffect(load, []);

  if (!registry) return null;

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

  const workspaceName = (id: string) => registry.workspaces.find((workspace) => workspace.id === id)?.name ?? id;

  return (
    <section className="mt-7">
      <h2 className={HEADING}>Host apps</h2>
      <p className="mb-3 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-3">
        Products that sign their people in to this instance and embed it. Give a host team these audiences.
      </p>
      <dl className="mb-4 grid max-w-[640px] grid-cols-[160px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
        <dt className="text-ink-2">Client assertion</dt>
        <dd className="m-0 break-all font-mono text-[12px] text-ink">{registry.audiences.clientAssertion}</dd>
        <dt className="text-ink-2">Launch token</dt>
        <dd className="m-0 break-all font-mono text-[12px] text-ink">{registry.audiences.launch}</dd>
        <dt className="text-ink-2">Host API</dt>
        <dd className="m-0 break-all font-mono text-[12px] text-ink">{registry.audiences.hostApi}</dd>
      </dl>

      {registry.hosts.length === 0 ? (
        <p className="mb-3 text-[12.5px] text-ink-3">No host app is registered.</p>
      ) : (
        <ul className="mb-4 flex max-w-[640px] flex-col">
          {registry.hosts.map((host) => (
            <HostRow
              key={host.hostId}
              host={host}
              workspaceName={workspaceName}
              busy={working === host.hostId}
              onToggle={(enabled) =>
                void act(host.hostId, () => endpoints.updateHost(host.hostId, { disabled: !enabled }))
              }
              onDelete={() => {
                if (window.confirm(`Delete the host app "${host.name}"? People it signed in can no longer launch.`)) {
                  void act(host.hostId, () => endpoints.deleteHost(host.hostId));
                }
              }}
            />
          ))}
        </ul>
      )}

      <NewHost registry={registry} onCreated={load} />

      {problem && (
        <div className="mt-2 max-w-[640px]">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}

      <h2 className={`${HEADING} mt-6`}>Signing keys</h2>
      <p className="mb-2 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-3">
        Published at /.well-known/jwks.json. A retired key stays published for a week after rotation.
      </p>
      <ul className="mb-2 flex max-w-[640px] flex-col">
        {keys.map((key) => (
          <li key={key.kid} className="flex items-center gap-2 py-1 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{key.kid}</span>
            {key.current ? <Badge tone="accent">Current</Badge> : <Badge>Retired</Badge>}
            <span className="text-ink-3">
              <RelativeTime iso={key.retiredAt ?? key.createdAt} prefix={key.retiredAt ? 'retired' : 'created'} />
            </span>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        busy={working === 'rotate'}
        onClick={() => {
          if (window.confirm('Rotate the signing key? Hosts pick up the new key from the JWKS.')) {
            void act('rotate', () => endpoints.rotateSigningKey());
          }
        }}
      >
        Rotate
      </Button>
    </section>
  );
}

function HostRow({
  host,
  workspaceName,
  busy,
  onToggle,
  onDelete,
}: {
  host: HostView;
  workspaceName: (id: string) => string;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  return (
    <li className="flex items-start gap-2.5 border-b border-line py-2 text-[12.5px]">
      <Switch checked={!host.disabled} disabled={busy} label={`${host.name} enabled`} onChange={onToggle} />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-ink">
          {host.name} <span className="font-mono text-[12px] font-normal text-ink-3">{host.hostId}</span>
        </span>
        <span className="block text-ink-3">
          {host.jwksUrl ? `JWKS ${host.jwksUrl}` : host.publicKey ? 'Public key' : host.hasHs256Secret ? 'Shared secret' : 'No key'}
          {' · '}
          {host.allowedWorkspaces.map(workspaceName).join(', ') || 'no workspaces'}
        </span>
        {host.allowedOrigins.length > 0 && (
          <span className="block truncate text-ink-3">Origins: {host.allowedOrigins.join(', ')}</span>
        )}
        <span className="block truncate text-ink-3">Scopes: {host.scopes.join(', ') || 'none'}</span>
      </span>
      <Button size="sm" tone="ghost" disabled={busy} onClick={onDelete}>
        Delete
      </Button>
    </li>
  );
}

function NewHost({ registry, onCreated }: { registry: HostRegistry; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [hostId, setHostId] = useState('');
  const [name, setName] = useState('');
  const [jwksUrl, setJwksUrl] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [origins, setOrigins] = useState('');
  const [dataEndpoint, setDataEndpoint] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [roles, setRoles] = useState('*=member');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!open) {
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Add host app
      </Button>
    );
  }

  const toggle = (list: string[], value: string, on: boolean) =>
    on ? [...list, value] : list.filter((item) => item !== value);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const { roleMap, invalid } = parseRoleMap(roles);
    if (invalid.length > 0) {
      setProblem(`Role map lines must look like "hostRole=member" or "hostRole=admin": ${invalid.join(', ')}`);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await endpoints.createHost({
        hostId: hostId.trim(),
        name: name.trim(),
        ...(jwksUrl.trim() ? { jwksUrl: jwksUrl.trim() } : {}),
        ...(publicKey.trim() ? { publicKey: publicKey.trim() } : {}),
        allowedWorkspaces: workspaces,
        allowedOrigins: parseLines(origins),
        ...(dataEndpoint.trim() ? { dataEndpoint: dataEndpoint.trim() } : {}),
        scopes,
        roleMap,
      });
      setOpen(false);
      setHostId('');
      setName('');
      setJwksUrl('');
      setPublicKey('');
      setWorkspaces([]);
      setOrigins('');
      setDataEndpoint('');
      setScopes([]);
      setRoles('*=member');
      onCreated();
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
      <label htmlFor="host-id" className="pt-1.5 text-ink-2">
        Host id
      </label>
      <TextInput id="host-id" value={hostId} onChange={(event) => setHostId(event.target.value)} placeholder="acme-erp" />
      <label htmlFor="host-name" className="pt-1.5 text-ink-2">
        Name
      </label>
      <TextInput id="host-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme ERP" />
      <label htmlFor="host-jwks" className="pt-1.5 text-ink-2">
        JWKS URL
      </label>
      <TextInput
        id="host-jwks"
        value={jwksUrl}
        onChange={(event) => setJwksUrl(event.target.value)}
        placeholder="https://host.example/.well-known/jwks.json"
      />
      <label htmlFor="host-key" className="pt-1.5 text-ink-2">
        Or a public key
      </label>
      <textarea
        id="host-key"
        rows={3}
        className={TEXTAREA}
        value={publicKey}
        onChange={(event) => setPublicKey(event.target.value)}
        placeholder="-----BEGIN PUBLIC KEY-----"
      />
      <span className="pt-0.5 text-ink-2">Workspaces</span>
      <div className="flex flex-col gap-1">
        {registry.workspaces.map((workspace) => (
          <label key={workspace.id} className="flex items-center gap-2 text-ink">
            <input
              type="checkbox"
              checked={workspaces.includes(workspace.id)}
              onChange={(event) => setWorkspaces(toggle(workspaces, workspace.id, event.target.checked))}
            />
            {workspace.name}
          </label>
        ))}
      </div>
      <label htmlFor="host-origins" className="pt-1.5 text-ink-2">
        Allowed origins
      </label>
      <textarea
        id="host-origins"
        rows={2}
        className={TEXTAREA}
        value={origins}
        onChange={(event) => setOrigins(event.target.value)}
        placeholder="One per line: https://app.host.example"
      />
      <label htmlFor="host-data" className="pt-1.5 text-ink-2">
        Data endpoint
      </label>
      <TextInput
        id="host-data"
        value={dataEndpoint}
        onChange={(event) => setDataEndpoint(event.target.value)}
        placeholder="Optional: https://host.example/oa/data"
      />
      <span className="pt-0.5 text-ink-2">Scopes</span>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {registry.scopes.map((scope) => (
          <label key={scope} className="flex items-center gap-2 font-mono text-[12px] text-ink">
            <input
              type="checkbox"
              checked={scopes.includes(scope)}
              onChange={(event) => setScopes(toggle(scopes, scope, event.target.checked))}
            />
            {scope}
          </label>
        ))}
      </div>
      <label htmlFor="host-roles" className="pt-1.5 text-ink-2">
        Role map
      </label>
      <textarea
        id="host-roles"
        rows={3}
        className={TEXTAREA}
        value={roles}
        onChange={(event) => setRoles(event.target.value)}
        placeholder="hostRole=member|admin, one per line"
      />
      <span />
      <div className="flex items-center gap-2">
        <Button size="sm" tone="primary" busy={busy} type="submit" disabled={!hostId.trim() || !name.trim()}>
          Add host app
        </Button>
        <Button size="sm" tone="ghost" type="button" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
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
