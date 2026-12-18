/**
 * A settings form generated from a widget's JSON Schema (the same Zod schema
 * that validates ops, via dashboardGuide()). Fields named `key`, `*_key` and
 * `*_keys` name fields of the widget's query result, so they become pickers
 * over those fields. Text and numbers commit when the field loses focus, so
 * one edit is one op, not one per keystroke.
 */

import { useEffect, useId, useState, type ReactNode } from 'react';

export type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  default?: unknown;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  anyOf?: JsonSchema[];
  additionalProperties?: JsonSchema | boolean;
};

export const humanize = (key: string) => {
  const text = key.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const isKeyField = (name: string) => name === 'key' || name.endsWith('_key');
const isKeysField = (name: string) => name.endsWith('_keys');

export interface SchemaFormProps {
  schema: JsonSchema;
  value: Record<string, unknown>;
  /** One field changed. undefined clears it (the op sends null). */
  onField: (name: string, value: unknown) => void;
  /** Fields a key picker offers. */
  columns: string[];
  /** Field names not to show (edited elsewhere). */
  skip?: string[];
  idPrefix?: string;
}

export function SchemaForm({ schema, value, onField, columns, skip, idPrefix }: SchemaFormProps) {
  const required = new Set(schema.required ?? []);
  return (
    <div className="oa-dash-form">
      {Object.entries(schema.properties ?? {}).map(([name, field]) =>
        skip?.includes(name) ? null : (
          <Field key={name} name={name} schema={field} required={required.has(name)} value={value[name]} onChange={(v) => onField(name, v)} columns={columns} idPrefix={idPrefix ?? ''} />
        ),
      )}
    </div>
  );
}

interface FieldProps {
  name: string;
  schema: JsonSchema;
  required: boolean;
  value: unknown;
  onChange: (value: unknown) => void;
  columns: string[];
  idPrefix: string;
}

function typeOf(schema: JsonSchema): string {
  if (schema.enum) return 'enum';
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') : schema.type;
  if (t) return t;
  if (schema.anyOf) return 'any';
  return 'any';
}

function Field({ name, schema, required, value, onChange, columns, idPrefix }: FieldProps) {
  const id = `${idPrefix}${useId()}`;
  const label = (
    <label className="oa-dash-form-label" htmlFor={id}>
      {humanize(name)}
      {required && <span aria-hidden="true"> *</span>}
    </label>
  );
  const shown = value ?? schema.default;
  const type = typeOf(schema);

  if (type === 'string' && isKeyField(name)) {
    const options = columns.includes(String(shown ?? '')) || shown === undefined ? columns : [String(shown), ...columns];
    return (
      <div className="oa-dash-form-row">
        {label}
        <select id={id} className="oa-dash-input" value={shown === undefined ? '' : String(shown)} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
          {!required && <option value="">—</option>}
          {required && shown === undefined && <option value="">Choose a field</option>}
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
              {!columns.includes(c) ? ' (not in the result)' : ''}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (type === 'array' && isKeysField(name) && typeOf(schema.items ?? {}) === 'string') {
    const list = Array.isArray(shown) ? (shown as string[]) : [];
    const all = [...new Set([...list, ...columns])];
    return (
      <fieldset className="oa-dash-form-row">
        <legend className="oa-dash-form-label">{humanize(name)}</legend>
        <div className="oa-dash-form-checks">
          {all.map((c) => (
            <label key={c} className="oa-dash-option">
              <input
                type="checkbox"
                checked={list.includes(c)}
                onChange={() => {
                  const next = list.includes(c) ? list.filter((x) => x !== c) : [...list, c];
                  onChange(next.length ? next : undefined);
                }}
              />
              {c}
              {!columns.includes(c) && <span className="oa-dash-muted"> (not in the result)</span>}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  switch (type) {
    case 'enum':
      return (
        <div className="oa-dash-form-row">
          {label}
          <select id={id} className="oa-dash-input" value={shown === undefined ? '' : String(shown)} onChange={(e) => onChange(e.target.value === '' ? undefined : schema.enum!.find((v) => String(v) === e.target.value))}>
            {shown === undefined && <option value="">—</option>}
            {schema.enum!.map((v) => (
              <option key={String(v)} value={String(v)}>
                {humanize(String(v))}
              </option>
            ))}
          </select>
        </div>
      );
    case 'boolean':
      return (
        <div className="oa-dash-form-row is-inline">
          <input id={id} type="checkbox" checked={Boolean(shown)} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </div>
      );
    case 'integer':
    case 'number':
      return (
        <div className="oa-dash-form-row">
          {label}
          <CommitInput id={id} type="number" value={shown === undefined ? '' : String(shown)} onCommit={(t) => onChange(t.trim() === '' ? undefined : Number(t))} />
        </div>
      );
    case 'string':
      return (
        <div className="oa-dash-form-row">
          {label}
          <CommitInput id={id} multiline={(schema.maxLength ?? 0) > 300} value={shown === undefined ? '' : String(shown)} onCommit={(t) => onChange(t === '' && !required ? undefined : t)} />
        </div>
      );
    case 'object':
      if (schema.properties) {
        const obj = (shown && typeof shown === 'object' ? shown : null) as Record<string, unknown> | null;
        return (
          <fieldset className="oa-dash-form-group">
            <legend className="oa-dash-form-label">
              <label className="oa-dash-option">
                <input
                  type="checkbox"
                  checked={obj !== null}
                  onChange={(e) => onChange(e.target.checked ? defaultsOf(schema) : undefined)}
                  aria-label={`Set ${humanize(name)}`}
                />
                {humanize(name)}
              </label>
            </legend>
            {obj && <SchemaForm schema={schema} value={obj} columns={columns} onField={(k, v) => onChange(withField(obj, k, v))} idPrefix={`${id}-`} />}
          </fieldset>
        );
      }
      return <JsonField id={id} label={label} value={shown} onChange={onChange} />;
    case 'array':
      if (schema.items && typeOf(schema.items) === 'object' && schema.items.properties) {
        const list = (Array.isArray(shown) ? shown : []) as Array<Record<string, unknown>>;
        return (
          <fieldset className="oa-dash-form-group">
            <legend className="oa-dash-form-label">{humanize(name)}</legend>
            {list.map((item, i) => (
              <div key={i} className="oa-dash-form-item">
                <SchemaForm
                  schema={schema.items!}
                  value={item}
                  columns={columns}
                  idPrefix={`${id}-${i}-`}
                  onField={(k, v) => onChange(list.map((x, j) => (j === i ? withField(x, k, v) : x)))}
                />
                <button type="button" className="oa-dash-link" onClick={() => onChange(list.length > 1 ? list.filter((_, j) => j !== i) : undefined)}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" className="oa-dash-button" onClick={() => onChange([...list, defaultsOf(schema.items!, columns)])}>
              Add {humanize(name).replace(/s$/, '').toLowerCase()}
            </button>
          </fieldset>
        );
      }
      return <JsonField id={id} label={label} value={shown} onChange={onChange} />;
    default:
      return <JsonField id={id} label={label} value={shown} onChange={onChange} />;
  }
}

function withField(obj: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...obj };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** A starting object with its required fields filled from defaults, enums and the first column. */
function defaultsOf(schema: JsonSchema, columns: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of schema.required ?? []) {
    const field = schema.properties?.[name] ?? {};
    if (field.default !== undefined) out[name] = field.default;
    else if (field.enum) out[name] = field.enum[0];
    else if (isKeyField(name) && columns[0]) out[name] = columns[0];
    else if (typeOf(field) === 'string') out[name] = name === 'color' ? 'accent' : name === 'label' ? 'Label' : '';
    else if (typeOf(field) === 'number' || typeOf(field) === 'integer') out[name] = 0;
  }
  return out;
}

/** An input that reports its text on blur or Enter, not on every keystroke. */
export function CommitInput({ id, value, onCommit, type = 'text', multiline }: { id?: string; value: string; onCommit: (text: string) => void; type?: string; multiline?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text !== value) onCommit(text);
  };
  if (multiline) {
    return <textarea id={id} className="oa-dash-input is-area" value={text} rows={5} onChange={(e) => setText(e.target.value)} onBlur={commit} />;
  }
  return (
    <input
      id={id}
      className="oa-dash-input"
      type={type}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

/** The fallback for shapes the form has no control for: edit them as JSON. */
function JsonField({ id, label, value, onChange }: { id: string; label: ReactNode; value: unknown; onChange: (v: unknown) => void }) {
  const [error, setError] = useState<string | null>(null);
  const text = value === undefined ? '' : JSON.stringify(value);
  return (
    <div className="oa-dash-form-row">
      {label}
      <CommitInput
        id={id}
        value={text}
        onCommit={(t) => {
          if (t.trim() === '') return onChange(undefined);
          try {
            onChange(JSON.parse(t));
            setError(null);
          } catch {
            // A bare word is taken as text.
            if (/^[^{}[\]"]+$/.test(t.trim())) {
              onChange(t.trim());
              setError(null);
            } else setError('That is not valid JSON.');
          }
        }}
      />
      {error && <span className="oa-dash-form-error">{error}</span>}
    </div>
  );
}
