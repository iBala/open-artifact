/**
 * A live doc for someone signed in: the editor and everything that works with
 * it (comments in the margin, suggestions, Ask AI, history).
 *
 * Its own module so the editor, Yjs and the rest load only when a doc opens,
 * not for every visitor to the home page.
 */

import type { CommentThread } from '@open-artifact/shared';
import type { SharedArtifact } from '../api';
import { DocEditor } from './DocEditor';
import { useDocAddons } from './collab/DocCollab';

export default function LiveDocBody({
  artifact,
  person,
  onTitle,
  threads,
  activeThreadId,
  revealCount,
  canComment,
  commenting,
  isOwner,
  onFocusThread,
  onRevealThread,
  onThreadsChanged,
}: {
  artifact: SharedArtifact;
  person: { id: string; name: string };
  onTitle?: (title: string) => void;
  threads: CommentThread[];
  activeThreadId: string | null;
  revealCount: number;
  canComment: boolean;
  commenting: boolean;
  isOwner: boolean;
  onFocusThread: (threadId: string | null) => void;
  onRevealThread: (threadId: string) => void;
  onThreadsChanged: () => void;
}) {
  const canEdit = artifact.youMay?.edit ?? false;
  const addons = useDocAddons({
    artifactId: artifact.id,
    person,
    canEdit,
    canComment,
    commenting,
    isOwner,
    threads,
    activeThreadId,
    revealCount,
    onFocusThread,
    onRevealThread,
    onThreadsChanged,
  });
  return (
    <DocEditor artifactId={artifact.id} person={person} canEdit={canEdit} onTitle={onTitle} addons={addons} />
  );
}
