import { el } from '../lib/dom';

export type ReplaceChoice = 'save' | 'open' | 'cancel';

/**
 * Asks what to do when opening a photo or project would replace work that is not saved as a file yet.
 * Closing the dialog with Esc counts as Cancel, so nothing is lost by accident.
 */
export function askReplace(photoName: string, opening: 'photo' | 'project'): Promise<ReplaceChoice> {
  const dialog = el<HTMLDialogElement>('replaceDialog');
  el('replaceTitle').textContent = opening === 'project' ? 'Open this project?' : 'Open another photo?';
  el('replaceText').textContent =
    `You have edits to “${photoName}” that are not saved as a project file. They stay in this browser for this photo, ` +
    'but what you see now will be replaced. Save a project file to continue later, or on another computer.';
  return new Promise((resolve) => {
    let choice: ReplaceChoice = 'cancel';
    const pick = (value: ReplaceChoice) => () => { choice = value; dialog.close(); };
    const save = el('replaceSave');
    const open = el('replaceOpen');
    const cancel = el('replaceCancel');
    const onSave = pick('save');
    const onOpen = pick('open');
    const onCancel = pick('cancel');
    save.addEventListener('click', onSave);
    open.addEventListener('click', onOpen);
    cancel.addEventListener('click', onCancel);
    dialog.addEventListener('close', () => {
      save.removeEventListener('click', onSave);
      open.removeEventListener('click', onOpen);
      cancel.removeEventListener('click', onCancel);
      resolve(choice);
    }, { once: true });
    dialog.showModal();
    cancel.focus();
  });
}
