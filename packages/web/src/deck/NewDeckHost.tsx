/** Answers "New deck": a blank one, a template drawn from its own slides, or a file. */

import { useEffect, useState } from 'react';
import { Modal, CloseButton, UploadIcon } from '../templates/Modal';
import { Spinner } from '../components/primitives';
import { useRouter } from '../router';
import { useFolders } from '../components/folders/FoldersProvider';
import { requestNewDoc } from '../components/folders/new-doc';
import type { NewDeckRequest } from '../components/folders/new-deck';
import { SlideView } from './SlideView';
import { Icon } from './icons';
import { deckApi, problemOf, slugOf, type DeckTemplate } from './api';
import './deck.css';

export default function NewDeck({ request, onClose }: { request: NewDeckRequest; onClose: () => void }) {
  const { navigate } = useRouter();
  const folders = useFolders();
  const [templates, setTemplates] = useState<DeckTemplate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    deckApi.templates().then(
      (answer) => live && setTemplates(answer.templates),
      (error: unknown) => {
        if (!live) return;
        setTemplates([]);
        setProblem(problemOf(error, 'The templates did not load. A blank deck still works.'));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const make = async (template: DeckTemplate | null) => {
    setBusy(template?.id ?? 'blank');
    setProblem(null);
    try {
      const made = await deckApi.create(template ? { template: template.id } : { title: 'Untitled deck' });
      if (request.folderId) folders.fileArtifact(made.id, request.folderId);
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      onClose();
      navigate(`/a/${slugOf(made.url)}`);
    } catch (error) {
      setProblem(problemOf(error, 'The deck was not made. Try again.'));
      setBusy(null);
    }
  };
  const remove = async (template: DeckTemplate) => {
    try {
      await deckApi.deleteTemplate(template.id);
      setTemplates((now) => now?.filter((one) => one.id !== template.id) ?? null);
      setRemoving(null);
    } catch (error) {
      setProblem(problemOf(error, 'The template was not deleted.'));
    }
  };

  const mine = templates?.filter((one) => one.source === 'personal') ?? [];
  const card = (template: DeckTemplate) => (
    <div key={template.id} className="oa-deck-card">
      <button type="button" disabled={busy !== null} onClick={() => void make(template)} aria-label={`Use ${template.title}`}>
        {template.preview.slides[0] && <SlideView deck={template.preview} slide={template.preview.slides[0]} width={284} number={1} inert />}
        <span className="oa-deck-card-more" aria-hidden="true">
          {template.preview.slides.slice(1, 4).map((slide, i) => <SlideView key={slide.id} deck={template.preview} slide={slide} width={92} number={i + 2} inert />)}
        </span>
        <strong>{template.title}{busy === template.id && <Spinner className="ml-2 inline" />}</strong>
        <span>{template.description || `${template.slide_count} slides`}</span>
      </button>
      {template.source === 'personal' && (
        removing === template.id ? (
          <p>Delete this template? <button type="button" onClick={() => void remove(template)}>Delete</button> <button type="button" onClick={() => setRemoving(null)}>Keep</button></p>
        ) : (
          <button type="button" className="oa-deck-card-delete" aria-label={`Delete the ${template.title} template`} title="Delete" onClick={() => setRemoving(template.id)}><Icon name="trash" size={14} /></button>
        )
      )}
    </div>
  );

  return (
    <Modal open onClose={onClose} label="Start a new deck" width={980} height={720}>
      <div className="oa-deck-gallery">
        <header>
          <h2>New deck</h2>
          <button type="button" className="oa-deck-wide" onClick={() => { onClose(); requestNewDoc({ folderId: request.folderId, onCreated: () => undefined, mode: 'import', as: 'deck' }); }}><UploadIcon size={14} /> Import PowerPoint, Google Slides or Markdown</button>
          <CloseButton onClick={onClose} />
        </header>
        <div className="oa-scroll">
          {problem && <p className="oa-deck-problem" role="alert">{problem}</p>}
          <div className="oa-deck-cards">
            <div className="oa-deck-card">
              <button type="button" autoFocus disabled={busy !== null} onClick={() => void make(null)}>
                <span className="oa-deck-blank"><Icon name="plus" size={26} /></span>
                <strong>Blank deck{busy === 'blank' && <Spinner className="ml-2 inline" />}</strong>
                <span>Start from nothing</span>
              </button>
            </div>
            {templates?.filter((one) => one.source === 'builtin').map(card)}
            {!templates && <Spinner />}
          </div>
          {mine.length > 0 && <><h3>My templates</h3><div className="oa-deck-cards">{mine.map(card)}</div></>}
        </div>
      </div>
    </Modal>
  );
}
