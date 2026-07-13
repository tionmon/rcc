import { escapeHtml, icon, uid } from '../utils.js';
import { t } from '../i18n.js';

const modalStack = [];

function getFocusable(container) {
  return [...container.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.hidden && element.offsetParent !== null);
}

export function closeModal(id, result) {
  const targetId = id || modalStack.at(-1)?.id;
  const entryIndex = modalStack.findIndex((entry) => entry.id === targetId);
  if (entryIndex < 0) return;
  const [entry] = modalStack.splice(entryIndex, 1);
  entry.element.remove();
  entry.cleanup?.();
  entry.onClose?.(result);
  entry.returnFocus?.focus?.({ preventScroll: true });
  if (!modalStack.length) document.body.classList.remove('modal-open');
}

export function openModal({
  id = uid('modal'),
  title = '',
  content = '',
  size = 'md',
  submitLabel = t('common.save'),
  cancelLabel = t('common.cancel'),
  danger = false,
  hideFooter = false,
  actions = null,
  onSubmit,
  onOpen,
  onClose,
  closeOnBackdrop = true,
} = {}) {
  const root = document.getElementById('modal-root');
  if (!root) throw new Error('Modal root was not found');
  const returnFocus = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.dataset.modalId = id;

  const customActions = Array.isArray(actions)
    ? actions.map((action, index) => `<button class="btn ${escapeHtml(action.className || 'btn-secondary')}" type="button" data-modal-action="${index}">${action.icon ? icon(action.icon, 17) : ''}${escapeHtml(action.label || '')}</button>`).join('')
    : '';

  backdrop.innerHTML = `
    <div class="modal modal-${escapeHtml(size)}" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
      <header class="modal-header">
        <h2 class="modal-title" id="${id}-title">${escapeHtml(title)}</h2>
        <button class="btn btn-ghost btn-icon" type="button" data-modal-close aria-label="${escapeHtml(t('common.close'))}">${icon('x', 18)}</button>
      </header>
      <div class="modal-body">${typeof content === 'string' ? content : ''}</div>
      ${hideFooter ? '' : `
        <footer class="modal-footer">
          ${customActions}
          <button class="btn btn-secondary" type="button" data-modal-close>${escapeHtml(cancelLabel)}</button>
          ${onSubmit ? `<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" data-modal-submit>${escapeHtml(submitLabel)}</button>` : ''}
        </footer>`}
    </div>`;

  const dialog = backdrop.querySelector('.modal');
  if (content instanceof Node) backdrop.querySelector('.modal-body').replaceChildren(content);
  const form = backdrop.querySelector('.modal-body form') || dialog;

  let busy = false;
  const close = (result) => {
    if (!busy) closeModal(id, result);
  };
  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = getFocusable(backdrop);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const onClick = async (event) => {
    if (event.target.closest('[data-modal-submit]')) await onFormSubmit(event);
    if (event.target === backdrop && closeOnBackdrop) close(false);
    if (event.target.closest('[data-modal-close]')) close(false);
    const actionButton = event.target.closest('[data-modal-action]');
    if (actionButton) {
      const action = actions[Number(actionButton.dataset.modalAction)];
      const actionResult = await action?.onClick?.(form, close);
      if (actionResult === true) close(actionResult);
    }
  };
  const onFormSubmit = async (event) => {
    event.preventDefault();
    if (!onSubmit || busy) return;
    const submitButton = backdrop.querySelector('[data-modal-submit]');
    busy = true;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.dataset.original = submitButton.innerHTML;
      submitButton.innerHTML = `<span class="spinner button-spinner" aria-hidden="true"></span><span class="visually-hidden">${escapeHtml(submitLabel)}</span>`;
    }
    try {
      const result = await onSubmit(form, event);
      if (result !== false) {
        busy = false;
        closeModal(id, result);
        return;
      }
    } finally {
      busy = false;
      if (submitButton?.isConnected) {
        submitButton.disabled = false;
        submitButton.innerHTML = submitButton.dataset.original || submitLabel;
      }
    }
  };

  backdrop.addEventListener('keydown', onKeydown);
  backdrop.addEventListener('click', onClick);
  if (form instanceof HTMLFormElement) form.addEventListener('submit', onFormSubmit);
  root.append(backdrop);
  document.body.classList.add('modal-open');
  modalStack.push({
    id,
    element: backdrop,
    returnFocus,
    onClose,
    cleanup: () => {
      backdrop.removeEventListener('keydown', onKeydown);
      backdrop.removeEventListener('click', onClick);
      if (form instanceof HTMLFormElement) form.removeEventListener('submit', onFormSubmit);
    },
  });

  window.requestAnimationFrame(() => {
    const target = backdrop.querySelector('[autofocus]') || getFocusable(backdrop)[0] || form;
    target.focus?.();
    onOpen?.(form, backdrop);
  });
  return id;
}

export function confirmModal({
  id,
  title = t('common.confirm'),
  message = '',
  confirmLabel = t('common.confirm'),
  cancelLabel = t('common.cancel'),
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    openModal({
      id,
      title,
      size: 'sm',
      content: `<p class="wrap-anywhere">${escapeHtml(message)}</p>`,
      submitLabel: confirmLabel,
      cancelLabel,
      danger,
      onSubmit: () => {
        settled = true;
        resolve(true);
        return true;
      },
      onClose: () => {
        if (!settled) resolve(false);
      },
    });
  });
}
