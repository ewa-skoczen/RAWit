import type { Preset } from '../state/presets';

interface PresetHandlers {
  apply: (preset: Preset) => void;
  save: (name: string) => void;
  remove: (preset: Preset) => void;
}

/** A list of presets (click to apply, × to delete your own) and a small form to save the current look. */
export function createPresetsPanel(root: HTMLElement, handlers: PresetHandlers) {
  const list = document.createElement('ul');
  list.className = 'presets';

  const form = document.createElement('form');
  form.className = 'preset-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 40;
  input.placeholder = 'Name for the current look';
  input.setAttribute('aria-label', 'Preset name');
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = 'Save';
  form.append(input, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    handlers.save(name);
    input.value = '';
  });

  root.append(list, form);

  return {
    render(presets: readonly Preset[]): void {
      list.replaceChildren(...presets.map((preset) => {
        const item = document.createElement('li');
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.className = 'apply';
        apply.textContent = preset.name;
        apply.addEventListener('click', () => handlers.apply(preset));
        item.append(apply);
        if (!preset.builtIn) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = '×';
          remove.setAttribute('aria-label', `Delete preset ${preset.name}`);
          remove.addEventListener('click', () => handlers.remove(preset));
          item.append(remove);
        }
        return item;
      }));
    },
  };
}
