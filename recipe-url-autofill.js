(() => {
  'use strict';

  const FORM_ID = 'recipeForm';

  function showToast(title, detail = '') {
    const toast = document.getElementById('toast');
    if (!toast) return;
    const strong = toast.querySelector('strong');
    const span = toast.querySelector('span');
    if (strong) strong.textContent = title;
    if (span) span.textContent = detail;
    toast.classList.add('show');
    window.setTimeout(() => toast.classList.remove('show'), 3600);
  }

  function cleanLines(value) {
    return String(value || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  }

  function validRecipeUrl(raw) {
    try {
      const url = new URL(String(raw || '').trim());
      return url.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  function setBusy(form, busy) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    button.disabled = busy;
    button.textContent = busy ? 'Reading recipe…' : 'Save recipe';
  }

  function addUrlHint(form) {
    const input = form.elements.url;
    const label = input?.closest('label');
    if (!label || label.querySelector('.recipe-url-save-hint')) return;
    const hint = document.createElement('small');
    hint.className = 'recipe-url-save-hint';
    hint.style.cssText = 'display:block;margin-top:6px;color:var(--muted);font-weight:600;line-height:1.4';
    hint.textContent = 'Paste a recipe link and choose Save recipe to load a preview. Review it before saving.';
    label.appendChild(hint);
  }

  function requireManualFields(form) {
    const name = form.elements.name;
    const ingredients = form.elements.ingredients;

    name.setCustomValidity('');
    ingredients.setCustomValidity('');

    if (!name.value.trim()) {
      name.setCustomValidity('Add a recipe name, or paste a Source URL so PanCoon can find it.');
      name.reportValidity();
      name.focus();
      return false;
    }

    if (!cleanLines(ingredients.value).length) {
      ingredients.setCustomValidity('Add at least one ingredient, or paste a Source URL so PanCoon can fill this in.');
      ingredients.reportValidity();
      ingredients.focus();
      return false;
    }

    return true;
  }

  async function fillFromUrl(form, url) {
    const response = await fetch(`/api/recipe-context?url=${encodeURIComponent(url.href)}`, {
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'PanCoon could not read that recipe page.');

    const ingredients = Array.isArray(data.ingredients) ? data.ingredients.filter(Boolean) : [];
    if (!ingredients.length || !Array.isArray(data.instructions) || !data.instructions.some(Boolean)) {
      throw new Error('PanCoon could not find both ingredients and directions. You can enter them manually.');
    }
    if (!form.closest('dialog').open || validRecipeUrl(form.elements.url.value)?.href !== url.href) return;

    if (!form.elements.name.value.trim()) {
      form.elements.name.value = data.name || url.hostname.replace(/^www\./, '');
    }
    if (!cleanLines(form.elements.ingredients.value).length) {
      form.elements.ingredients.value = ingredients.join('\n');
    }
    if (!cleanLines(form.elements.instructions.value).length && Array.isArray(data.instructions)) {
      form.elements.instructions.value = data.instructions.filter(Boolean).join('\n');
    }
    if (!Number(form.elements.prepMinutes.value) && Number(data.prepMinutes)) {
      form.elements.prepMinutes.value = Number(data.prepMinutes);
    }
    if (!Number(form.elements.cookMinutes.value) && Number(data.cookMinutes)) {
      form.elements.cookMinutes.value = Number(data.cookMinutes);
    }
    if (!form.elements.servings.value.trim() && data.servings) {
      form.elements.servings.value = data.servings;
    }
    if (data.sourceUrl) {
      form.elements.url.value = data.sourceUrl;
    }

    return data;
  }

  async function captureRecipeSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.id !== FORM_ID) return;

    const rawUrl = form.elements.url.value.trim();
    const needsImport = Boolean(rawUrl) && (
      !form.elements.name.value.trim() ||
      !cleanLines(form.elements.ingredients.value).length
    );

    if (!needsImport) {
      if (!requireManualFields(form)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    const url = validRecipeUrl(rawUrl);
    if (!url) {
      form.elements.url.setCustomValidity('Paste a full HTTPS recipe link.');
      form.elements.url.reportValidity();
      form.elements.url.focus();
      return;
    }
    form.elements.url.setCustomValidity('');

    setBusy(form, true);
    showToast('Reading the recipe link…', 'The raccoon is rummaging through the ingredient list.');

    try {
      const data = await fillFromUrl(form, url);
      if (!data) return;
      form.dispatchEvent(new CustomEvent('pancoon:recipe-preview', { detail: data }));
      showToast('Recipe ready to review.', 'Choose Save recipe when you’re ready.');
    } catch (error) {
      showToast('Recipe import failed.', error.message || 'That site would not give PanCoon a readable recipe card.');
    } finally {
      setBusy(form, false);
    }
  }

  function setup() {
    const form = document.getElementById(FORM_ID);
    if (!form) return;

    // Native required-field validation used to stop the submit before PanCoon
    // had a chance to read the URL. We validate manually so URL-only saves work.
    form.noValidate = true;
    addUrlHint(form);
    const photo = form.querySelector('[data-recipe-import-preview]');
    form.addEventListener('reset', () => {
      photo.hidden = true;
      photo.removeAttribute('src');
    });
    form.addEventListener('pancoon:recipe-preview', event => {
      photo.hidden = !event.detail.imageUrl;
      if (event.detail.imageUrl) photo.src = event.detail.imageUrl;
    });
    photo.addEventListener('error', () => { photo.hidden = true; });

    form.elements.name?.addEventListener('input', () => form.elements.name.setCustomValidity(''));
    form.elements.ingredients?.addEventListener('input', () => form.elements.ingredients.setCustomValidity(''));
    form.elements.url?.addEventListener('input', () => form.elements.url.setCustomValidity(''));

    document.addEventListener('submit', captureRecipeSubmit, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setup, { once: true });
  } else {
    setup();
  }
})();
