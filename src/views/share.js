// Tarjeta "Usar la app los dos" en Ajustes: crear el código, unirse y ver el estado.
import { icons, iconTile } from '../art.js';
import { esc, openSheet, toast, confirmDialog } from '../ui.js';
import { copyText, shareText } from '../media.js';
import { isIOS, isStandalone, isNativeApp } from '../pwa.js';
import { syncStatus, createSpace, joinSpace, leaveSpace, formatCode, inviteLink } from '../sync.js';

function statusBadge(st) {
  if (st.error) return `<span class="badge warn">Revisar</span>`;
  if (!st.online) return `<span class="badge warn">Sin internet</span>`;
  if (st.pending) return `<span class="badge neutral">Enviando…</span>`;
  return `<span class="badge ok">Conectados</span>`;
}

function statusLine(st) {
  if (st.error) return esc(st.error);
  if (!st.online) return 'Tus cambios se guardan aquí y se envían cuando vuelva el internet.';
  if (st.pending) return 'Enviando tus cambios al otro celular…';
  return 'Todo al día en los dos celulares.';
}

export function shareCardHTML() {
  const st = syncStatus();
  if (!st.available) return '';
  if (!st.paired) {
    return `
      <section class="card" id="share-card">
        <div class="settings-head">
          ${iconTile('heart', 'pink', 'md')}
          <div><h3 class="card-h">Usar la app los dos</h3><p class="muted">Las notas, las fotos y las fechas se ven en los dos celulares. Lo que uno agrega le aparece al otro.</p></div>
        </div>
        <div class="row-actions">
          <button class="btn small" data-share="create">${icons.plus} Crear código</button>
          <button class="btn secondary small" data-share="join">Tengo un código</button>
        </div>
      </section>`;
  }
  return `
    <section class="card" id="share-card">
      <div class="settings-head">
        ${iconTile('heart', 'pink', 'md')}
        <div class="grow"><h3 class="card-h">Usar la app los dos</h3><p class="muted" data-sync-line>${statusLine(st)}</p></div>
        <span data-sync-badge>${statusBadge(st)}</span>
      </div>
      <div class="code-box">
        <span class="code-label">Código para unirse</span>
        <b class="code-value">${formatCode(st.code)}</b>
        <button class="icon-btn plain" data-share="copy" aria-label="Copiar código">${icons.copy}</button>
      </div>
      <button class="btn wa small block" data-share="invite">${icons.whatsapp} Enviar invitación a Luisa</button>
      <p class="muted share-note">Los recordatorios son de cada celular: cada quien tiene los suyos.</p>
      <button class="btn ghost small block" data-share="leave">Dejar de compartir en este celular</button>
    </section>`;
}

function inviteText(code) {
  const steps = isNativeApp
    ? ''
    : `\n\n1. Abre este enlace en Safari: ${inviteLink(code)}\n2. Toca Compartir → “Agregar a inicio”.\n3. Abre la app desde tu inicio, ve a Ajustes → “Tengo un código” y escribe:`;
  return `Instala nuestra app y así vemos juntos las notas y las fotos.${steps}\n\n${formatCode(code)}`;
}

/** Ventana para escribir el código del otro celular. */
export function openJoinSheet(prefill = '', onDone) {
  const inBrowser = !isNativeApp && isIOS && !isStandalone();
  const sheet = openSheet({
    title: 'Unirme con un código',
    html: `
      ${
        inBrowser
          ? `<div class="tip">${icons.home}<span>Primero agrega la app a tu inicio (Compartir → <b>“Agregar a inicio”</b>), ábrela desde ahí y escribe este código en Ajustes.</span></div>`
          : ''
      }
      <label class="field">
        <span>Código de 12 letras y números</span>
        <input name="code" class="code-input" autocomplete="off" autocapitalize="characters" spellcheck="false"
          placeholder="ABCD-EFGH-JKLM" value="${esc(prefill ? formatCode(prefill) : '')}" />
      </label>
      <p class="muted share-note">Las notas y fotos de este celular se juntan con las del otro.</p>
      <div class="sheet-actions"><button class="btn grow" data-join>Unirme</button></div>`,
  });
  const btn = sheet.body.querySelector('[data-join]');
  btn.addEventListener('click', async () => {
    const input = sheet.body.querySelector('[name=code]').value;
    btn.disabled = true;
    btn.textContent = 'Conectando…';
    try {
      await joinSpace(input, (n, t) => t && toast(`Enviando fotos ${n}/${t}…`));
      sheet.close();
      toast('¡Listo! Ya están conectados');
      onDone?.();
    } catch (e) {
      toast(e.message || 'No se pudo conectar');
      btn.disabled = false;
      btn.textContent = 'Unirme';
    }
  });
  return sheet;
}

/** Conecta los botones de la tarjeta. `rerender` vuelve a dibujar Ajustes. */
export function wireShareCard(view, rerender) {
  const card = view.querySelector('#share-card');
  if (!card) return;

  // Actualiza solo el estado (sin redibujar la pantalla) cuando cambia la conexión.
  const onSync = () => {
    if (!card.isConnected) return window.removeEventListener('luisa:sync', onSync);
    const st = syncStatus();
    const badge = card.querySelector('[data-sync-badge]');
    const line = card.querySelector('[data-sync-line]');
    if (badge) badge.innerHTML = statusBadge(st);
    if (line) line.innerHTML = statusLine(st);
  };
  window.addEventListener('luisa:sync', onSync);

  card.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-share]');
    if (!el) return;
    const act = el.dataset.share;
    const st = syncStatus();
    if (act === 'create') {
      el.disabled = true;
      el.textContent = 'Creando…';
      try {
        await createSpace((n, t) => t && toast(`Subiendo fotos ${n}/${t}…`));
        toast('¡Listo! Ahora envíale el código a Luisa');
        rerender();
      } catch (err) {
        toast(err.message || 'No se pudo crear');
        rerender();
      }
    } else if (act === 'join') {
      openJoinSheet('', rerender);
    } else if (act === 'copy') {
      await copyText(formatCode(st.code));
      toast('Código copiado');
    } else if (act === 'invite') {
      await shareText(inviteText(st.code));
    } else if (act === 'leave') {
      const ok = await confirmDialog({
        title: '¿Dejar de compartir?',
        text: 'Este celular deja de recibir los cambios del otro. Lo que ya tienes aquí se queda guardado.',
        ok: 'Dejar de compartir',
        danger: true,
      });
      if (!ok) return;
      await leaveSpace();
      toast('Este celular ya no comparte');
      rerender();
    }
  });
}
