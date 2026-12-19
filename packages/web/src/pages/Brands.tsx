/**
 * Your brands: each company's letterhead, logo, colour, font, footer and
 * watermark, ready to apply to a doc. A workspace admin can share one with
 * everybody in the workspace.
 */

import { useCallback, useEffect, useState } from 'react';
import { endpoints, ApiError, type Brand, type WorkspaceView } from '../api.js';
import { Button, Dialog, EmptyState, ErrorNote } from '../components/primitives.js';
import { Switch } from '../components/share/ProtectedLink.js';
import { BrandEditor, BrandPreview } from '../components/BrandEditor.js';

export function Brands() {
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceView | null>(null);
  const [editing, setEditing] = useState<{ brand: Brand | null } | null>(null);
  const [deleting, setDeleting] = useState<Brand | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    endpoints.brands().then(
      (answer) => setBrands(answer.brands),
      () => setFailed(true),
    );
  }, []);

  useEffect(load, [load]);
  useEffect(() => {
    endpoints.workspaces().then(
      (listing) => setWorkspace(listing.workspaces.find((one) => one.id === listing.current) ?? null),
      () => setWorkspace(null),
    );
  }, []);

  const isAdmin = workspace?.role === 'admin';

  const share = async (brand: Brand, shared: boolean) => {
    setProblem(null);
    try {
      await endpoints.updateBrand(brand.id, { shared });
      load();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
    }
  };

  const remove = async (brand: Brand) => {
    setProblem(null);
    try {
      await endpoints.deleteBrand(brand.id);
      setDeleting(null);
      load();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'The brand could not be deleted.');
    }
  };

  return (
    <div className="mx-auto w-full max-w-[880px] px-6 py-9">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[17px]">Brands</h1>
          <p className="mt-1.5 max-w-[62ch] text-[12.5px] leading-relaxed text-ink-3">
            Your company’s letterhead, logo, colour and footer, kept once. Apply a brand from any doc’s ⋯ menu, or pick it
            when you start a letter or invoice from a template.
          </p>
        </div>
        <Button tone="primary" onClick={() => setEditing({ brand: null })}>
          New brand
        </Button>
      </div>

      {failed && (
        <div className="mt-5">
          <ErrorNote onRetry={load}>Could not load your brands.</ErrorNote>
        </div>
      )}
      {problem && (
        <div className="mt-5">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}

      {brands && brands.length === 0 && (
        <div className="mt-8">
          <EmptyState title="No brands yet">
            Add your company once: name, logo, colour and address. Every letter, invoice and proposal can then carry it in
            one click.
          </EmptyState>
        </div>
      )}

      <div className="mt-7 grid gap-5 sm:grid-cols-2">
        {brands?.map((brand) => (
          <article key={brand.id} className="flex flex-col gap-3">
            <button
              type="button"
              className="block rounded-[--radius-lg] text-left outline-offset-2 transition-transform duration-100 hover:-translate-y-px disabled:pointer-events-none"
              onClick={() => setEditing({ brand })}
              disabled={!brand.canEdit}
              aria-label={`Edit ${brand.name}`}
            >
              <BrandPreview
                header={{
                  style: brand.headerStyle,
                  logo: null,
                  name: brand.name,
                  tagline: brand.tagline,
                  details: [brand.address, brand.contact, brand.website].filter(Boolean).join('\n'),
                  color: brand.color,
                }}
                logoSrc={brand.logoUrl}
                font={brand.font}
                footer={brand.footerText || [brand.name, brand.address].filter(Boolean).join(' · ')}
                watermark={brand.watermarkText}
              />
            </button>
            <div className="flex items-center gap-2 px-1">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: brand.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{brand.name}</span>
              {!brand.mine && <span className="text-[11.5px] text-ink-3">Shared with the workspace</span>}
              {brand.canEdit && (
                <>
                  <Button size="sm" tone="ghost" onClick={() => setEditing({ brand })}>
                    Edit
                  </Button>
                  <Button size="sm" tone="ghost" onClick={() => setDeleting(brand)}>
                    Delete
                  </Button>
                </>
              )}
            </div>
            {isAdmin && brand.canEdit && (
              <label className="flex items-center justify-between gap-3 px-1 text-[12.5px] text-ink-2">
                Everyone in {workspace?.name} can use it
                <Switch checked={brand.shared} disabled={false} onChange={(on) => void share(brand, on)} label={`Share ${brand.name} with the workspace`} />
              </label>
            )}
          </article>
        ))}
      </div>

      {editing && (
        <BrandEditor open brand={editing.brand} onClose={() => setEditing(null)} onSaved={() => load()} />
      )}

      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'this brand'}?`}
        description="Docs it was applied to keep their letterhead. You can’t apply it to new docs once it’s gone."
        footer={
          <>
            <Button tone="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button tone="danger" onClick={() => deleting && void remove(deleting)}>
              Delete brand
            </Button>
          </>
        }
      />
    </div>
  );
}
