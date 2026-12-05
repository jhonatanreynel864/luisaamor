// Comparte notas, fotos y fechas especiales entre dos celulares (Firebase Firestore).
//
// Cómo funciona:
// - Los dos celulares usan el mismo "espacio", identificado por un código de 12
//   letras y números que solo ustedes conocen.
// - Cada celular sigue guardando todo en su memoria (IndexedDB), así que la app
//   abre rápido y funciona sin internet. Los cambios se envían a la nube cuando hay
//   conexión, y lo que el otro cambia llega solo.
// - Los recordatorios no se comparten: cada quien tiene los suyos.
//
// Estructura en Firestore:
//   espacios/{código}/info/espacio      → existe si el código es válido
//   espacios/{código}/info/fechas       → aniversario y cumpleaños
//   espacios/{código}/notas/{id}        → cada nota
//   espacios/{código}/fotos/{id}        → datos de cada foto (texto, fecha, tamaño)
//   espacios/{código}/fotosData/{id}_t  → miniatura (base64)
//   espacios/{código}/fotosData/{id}_N  → foto completa, en partes de hasta 700 KB
import { firebaseConfig } from './firebase-config.js';
import {
  state,
  hooks,
  kvGet,
  kvSet,
  getAllPhotos,
  getPhoto,
  putPhoto,
  deletePhoto,
  storeNotes,
  storeSettings,
  TEMPLATE_NOTE,
} from './state.js';
import { syncSpecialDates } from './notify.js';
import { forgetPhotoURLs } from './media.js';

const EMULATOR = import.meta.env.VITE_FIRESTORE_EMULATOR || '';
const CONFIG = EMULATOR ? { apiKey: 'demo-key', projectId: 'demo-luisa', appId: 'demo-app' } : firebaseConfig;

/** ¿Está configurada la nube? Si no, la app funciona solo en este celular. */
export const syncAvailable = !!CONFIG?.projectId;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin I, O, 0, 1 para no confundirse
const CODE_LEN = 12;
const CHUNK = 700_000;
const NOTE_KEYS = ['id', 'title', 'body', 'cat', 'pinned', 'created', 'updated'];
const PHOTO_KEYS = ['id', 'caption', 'date', 'created', 'w', 'h'];
const DATE_KEYS = ['anniversary', 'birthday'];

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

export const formatCode = (c = '') => (c.match(/.{1,4}/g) || []).join('-');

/** Saca el código de lo que la persona pegue: el código, el enlace o el mensaje entero. */
export function parseCode(text = '') {
  const s = String(text).toUpperCase();
  const fromLink = s.match(/CODIGO=([A-Z0-9-]+)/);
  if (fromLink) return fromLink[1].replace(/[^A-Z0-9]/g, '');
  const dashed = s.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/);
  if (dashed) return dashed[0].replace(/-/g, '');
  return s.replace(/[^A-Z0-9]/g, '');
}

const pick = (o, keys) => {
  const out = {};
  for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) out[k] = o[k];
  return out;
};
const stable = (o) => JSON.stringify(o, Object.keys(o).sort());
const noteJSON = (n) => stable(pick(n, NOTE_KEYS));
const photoJSON = (p) => stable(pick(p, PHOTO_KEYS));
const datesOf = (s) => ({ anniversary: s.anniversary || '', birthday: s.birthday || '' });

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function base64ToBlob(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
}

const withTimeout = (p, ms, msg) =>
  Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), ms))]);

// ---------------------------------------------------------------------------
// Estado de la conexión

let fb = null; // { db, fs }
let code = null;
let unsubs = [];
let lastNotes = null; // id → JSON de cada nota tal como está en la nube
let lastPhotos = null; // id → JSON de los datos de cada foto en la nube
const photoParts = new Map(); // id → cuántas partes tiene la foto completa
let lastDates = null;
const pendingPhotos = new Set(); // fotos que este celular está subiendo
const status = { online: false, pending: false, error: '' };

function setStatus(patch) {
  Object.assign(status, patch);
  window.dispatchEvent(new CustomEvent('luisa:sync'));
}

/** Avisa a la pantalla que llegaron cambios del otro celular. */
function changed(what) {
  window.dispatchEvent(new CustomEvent('luisa:remote', { detail: { what } }));
}

export function syncStatus() {
  return { available: syncAvailable, paired: !!code, code, ...status };
}

function friendlyError(e) {
  const c = e?.code || '';
  if (c.includes('permission-denied')) return 'La nube no permite el acceso (revisa las reglas de Firestore).';
  if (c.includes('unavailable')) return 'Sin conexión con la nube.';
  if (c.includes('resource-exhausted')) return 'Se llenó el espacio gratis de la nube por hoy.';
  return e?.message || 'Error desconocido';
}

async function loadFirebase() {
  if (fb) return fb;
  const [{ initializeApp }, fs] = await Promise.all([import('firebase/app'), import('firebase/firestore')]);
  const app = initializeApp(CONFIG);
  let db;
  try {
    db = fs.initializeFirestore(app, {
      ignoreUndefinedProperties: true,
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
    });
  } catch (e) {
    console.warn('Firestore sin caché persistente', e);
    db = fs.getFirestore(app);
  }
  if (EMULATOR) {
    const [host, port] = EMULATOR.split(':');
    fs.connectFirestoreEmulator(db, host, Number(port));
  }
  fb = { db, fs };
  return fb;
}

const ref = (coll, id) => fb.fs.doc(fb.db, 'espacios', code, coll, id);
const col = (coll) => fb.fs.collection(fb.db, 'espacios', code, coll);

/** Ejecuta una escritura cuando Firebase esté listo, sin bloquear la pantalla. */
function run(task) {
  const forCode = code;
  return loadFirebase()
    .then(() => {
      if (code && code === forCode) return task(fb.fs, fb.db);
    })
    .catch((e) => {
      console.warn('sync', e);
      setStatus({ error: friendlyError(e) });
    });
}

// ---------------------------------------------------------------------------
// Enviar cambios de este celular

function onNotesSaved(notes) {
  if (!code || !lastNotes) return;
  const sets = [];
  const dels = [];
  const ids = new Set();
  for (const n of notes) {
    ids.add(n.id);
    const j = noteJSON(n);
    if (lastNotes.get(n.id) !== j) {
      sets.push(pick(n, NOTE_KEYS));
      lastNotes.set(n.id, j);
    }
  }
  for (const id of [...lastNotes.keys()]) {
    if (!ids.has(id)) {
      dels.push(id);
      lastNotes.delete(id);
    }
  }
  if (!sets.length && !dels.length) return;
  run(async (fs, db) => {
    const b = fs.writeBatch(db);
    sets.forEach((n) => b.set(ref('notas', n.id), n));
    dels.forEach((id) => b.delete(ref('notas', id)));
    await b.commit();
  });
}

function onSettingsSaved(settings) {
  if (!code || lastDates === null) return;
  const d = datesOf(settings);
  const j = stable(d);
  if (j === lastDates) return;
  lastDates = j;
  run((fs) => fs.setDoc(ref('info', 'fechas'), d));
}

async function uploadPhoto(fs, db, photo) {
  const meta = pick(photo, PHOTO_KEYS);
  const b = fs.writeBatch(db);
  const data = photo.blob ? await blobToBase64(photo.blob) : '';
  const parts = [];
  for (let i = 0; i < data.length; i += CHUNK) parts.push(data.slice(i, i + CHUNK));
  parts.forEach((d, k) => b.set(ref('fotosData', `${photo.id}_${k}`), { d }));
  if (photo.thumb) b.set(ref('fotosData', `${photo.id}_t`), { d: await blobToBase64(photo.thumb) });
  b.set(ref('fotos', photo.id), { ...meta, parts: parts.length, updated: Date.now() });
  photoParts.set(photo.id, parts.length);
  return b.commit();
}

function onPhotoPut(photo) {
  if (!code || !lastPhotos) return;
  const j = photoJSON(photo);
  const prev = lastPhotos.get(photo.id);
  if (prev === j) return;
  lastPhotos.set(photo.id, j);
  if (prev !== undefined) {
    // Ya está en la nube: solo cambió el texto o la fecha.
    run((fs) => fs.setDoc(ref('fotos', photo.id), { ...pick(photo, PHOTO_KEYS), updated: Date.now() }, { merge: true }));
    return;
  }
  pendingPhotos.add(photo.id);
  run((fs, db) => uploadPhoto(fs, db, photo));
}

function onPhotoDelete(id) {
  if (!code || !lastPhotos) return;
  lastPhotos.delete(id);
  pendingPhotos.delete(id);
  const parts = photoParts.get(id) ?? 4;
  photoParts.delete(id);
  run(async (fs, db) => {
    const b = fs.writeBatch(db);
    b.delete(ref('fotos', id));
    b.delete(ref('fotosData', `${id}_t`));
    for (let k = 0; k < parts; k++) b.delete(ref('fotosData', `${id}_${k}`));
    await b.commit();
  });
}

hooks.notes = onNotesSaved;
hooks.settings = onSettingsSaved;
hooks.photoPut = onPhotoPut;
hooks.photoDelete = onPhotoDelete;

// ---------------------------------------------------------------------------
// Recibir cambios del otro celular

function applyNotes(snap) {
  setStatus({ online: !snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites, error: '' });
  // Sin internet y sin copia guardada: no borrar nada de lo que hay en el celular.
  if (snap.empty && snap.metadata.fromCache) return;
  const notes = snap.docs.map((d) => d.data());
  lastNotes = new Map(notes.map((n) => [n.id, noteJSON(n)]));
  const now = JSON.stringify(state.notes.map(noteJSON).sort());
  const next = JSON.stringify(notes.map(noteJSON).sort());
  if (now === next) return;
  state.notes = notes;
  storeNotes();
  changed('notes');
}

async function applyDates(snap) {
  if (!snap.exists()) return;
  const d = datesOf(snap.data());
  lastDates = stable(d);
  if (stable(datesOf(state.settings)) === lastDates) return;
  Object.assign(state.settings, d);
  await storeSettings();
  await syncSpecialDates().catch(() => {});
  changed('settings');
}

// Descarga de fotos nuevas en segundo plano, una por una.
const downloadQueue = new Map();
const lastTry = new Map(); // id → cuándo se intentó bajar por última vez
let downloading = false;

function queueDownload(meta) {
  if (Date.now() - (lastTry.get(meta.id) || 0) < 60_000) return;
  lastTry.set(meta.id, Date.now());
  downloadQueue.set(meta.id, meta);
  if (!downloading) processDownloads();
}

async function processDownloads() {
  downloading = true;
  try {
    while (downloadQueue.size && code) {
      const [id, meta] = downloadQueue.entries().next().value;
      downloadQueue.delete(id);
      try {
        await downloadPhoto(meta);
      } catch (e) {
        console.warn('No se pudo bajar la foto', id, e);
      }
    }
  } finally {
    downloading = false;
  }
}

async function downloadPhoto(meta) {
  const { fs } = fb;
  const cur = await getPhoto(meta.id);
  if (!cur || (cur.thumb && cur.blob)) return;
  let thumb = cur.thumb;
  if (!thumb) {
    const t = await fs.getDoc(ref('fotosData', `${meta.id}_t`));
    if (t.exists()) thumb = base64ToBlob(t.data().d);
  }
  let blob = cur.blob;
  if (!blob && meta.parts) {
    const parts = [];
    for (let k = 0; k < meta.parts; k++) {
      const s = await fs.getDoc(ref('fotosData', `${meta.id}_${k}`));
      if (!s.exists()) return;
      parts.push(s.data().d);
    }
    blob = base64ToBlob(parts.join(''));
  }
  const latest = await getPhoto(meta.id);
  if (!latest) return; // la borraron mientras bajaba
  forgetPhotoURLs(meta.id);
  await putPhoto({ ...latest, thumb: thumb || null, blob: blob || null, v: (latest.v || 0) + 1 }, { local: true });
  state.photos = await getAllPhotos();
  changed('photos');
}

let photoChain = Promise.resolve();
function applyPhotos(snap) {
  if (snap.empty && snap.metadata.fromCache) return;
  const metas = snap.docs.map((d) => d.data());
  lastPhotos = new Map(metas.map((m) => [m.id, photoJSON(m)]));
  metas.forEach((m) => photoParts.set(m.id, m.parts || 0));
  const fromServer = !snap.metadata.hasPendingWrites;
  photoChain = photoChain.then(async () => {
    let touched = false;
    // Se lee lo guardado en el celular (no la lista en pantalla), que siempre está al día.
    const all = await getAllPhotos();
    const local = new Map(all.map((p) => [p.id, p]));
    for (const m of metas) {
      if (fromServer) pendingPhotos.delete(m.id);
      const p = local.get(m.id);
      if (!p) {
        await putPhoto({ ...pick(m, PHOTO_KEYS), blob: null, thumb: null }, { local: true });
        touched = true;
        queueDownload(m);
      } else {
        if (photoJSON(p) !== photoJSON(m)) {
          await putPhoto({ ...p, ...pick(m, PHOTO_KEYS) }, { local: true });
          touched = true;
        }
        if ((!p.thumb || !p.blob) && !pendingPhotos.has(m.id)) queueDownload(m);
      }
    }
    const ids = new Set(metas.map((m) => m.id));
    for (const p of all) {
      if (!ids.has(p.id) && !pendingPhotos.has(p.id)) {
        await deletePhoto(p.id, { local: true });
        forgetPhotoURLs(p.id);
        touched = true;
      }
    }
    if (touched) {
      state.photos = await getAllPhotos();
      changed('photos');
    }
  }).catch((e) => console.warn('sync fotos', e));
  return photoChain;
}

function listen() {
  stopListening();
  const { fs } = fb;
  const opts = { includeMetadataChanges: true };
  const onError = (e) => {
    console.warn('sync listen', e);
    setStatus({ error: friendlyError(e), online: false });
  };
  unsubs = [
    fs.onSnapshot(col('notas'), opts, applyNotes, onError),
    fs.onSnapshot(col('fotos'), opts, applyPhotos, onError),
    fs.onSnapshot(ref('info', 'fechas'), applyDates, onError),
  ];
}

function stopListening() {
  unsubs.forEach((u) => u());
  unsubs = [];
}

/** Lo que hay en este celular se toma como lo último que se sabe de la nube. */
function rememberLocal() {
  lastNotes = new Map(state.notes.map((n) => [n.id, noteJSON(n)]));
  lastPhotos = new Map(state.photos.map((p) => [p.id, photoJSON(p)]));
  lastDates = stable(datesOf(state.settings));
}

// ---------------------------------------------------------------------------
// Conectar y desconectar

/** Al abrir la app: si este celular ya está conectado, empieza a sincronizar. */
export async function initSync() {
  if (!syncAvailable) return;
  const saved = await kvGet('sync').catch(() => null);
  if (!saved?.code) return;
  code = saved.code;
  rememberLocal();
  setStatus({ error: '' });
  try {
    await loadFirebase();
    if (code === saved.code) listen();
  } catch (e) {
    setStatus({ error: friendlyError(e) });
  }
}

// Si la primera vez no había internet para cargar Firebase, reintentar al volver.
window.addEventListener('online', () => {
  if (syncAvailable && code && !unsubs.length) initSync();
});

/** Sube todo lo que hay en este celular al espacio (al crearlo o al unirse). */
async function uploadEverything(onProgress) {
  const { fs, db } = fb;
  const notes = state.notes.map((n) => pick(n, NOTE_KEYS));
  for (let i = 0; i < notes.length; i += 400) {
    const b = fs.writeBatch(db);
    notes.slice(i, i + 400).forEach((n) => b.set(ref('notas', n.id), n));
    b.commit().catch((e) => setStatus({ error: friendlyError(e) }));
  }
  fs.setDoc(ref('info', 'fechas'), datesOf(state.settings)).catch(() => {});
  const photos = state.photos.filter((p) => p.blob || p.thumb);
  photos.forEach((p) => pendingPhotos.add(p.id));
  const commits = [];
  for (const p of photos) commits.push(uploadPhoto(fs, db, p));
  // Ya quedó todo guardado para enviarse; desde aquí se puede escuchar a la nube.
  listen();
  let done = 0;
  onProgress?.(0, photos.length);
  await Promise.all(
    commits.map((c) =>
      c.then(
        () => onProgress?.(++done, photos.length),
        (e) => setStatus({ error: friendlyError(e) }),
      ),
    ),
  );
}

/** Crea un espacio nuevo con lo que hay en este celular. Devuelve el código. */
export async function createSpace(onProgress) {
  if (!syncAvailable) throw new Error('La nube aún no está configurada');
  const { fs } = await loadFirebase();
  const newOne = newCode();
  code = newOne;
  try {
    // Esperar a la nube confirma que hay internet y que las reglas están bien.
    await withTimeout(
      fs.setDoc(ref('info', 'espacio'), { app: 'luisa', created: Date.now() }),
      20000,
      'No se pudo conectar. Revisa tu internet e intenta otra vez.',
    );
  } catch (e) {
    code = null;
    throw new Error(friendlyError(e));
  }
  await kvSet('sync', { code: newOne, since: Date.now() });
  rememberLocal();
  setStatus({ error: '', online: true });
  await uploadEverything(onProgress);
  return newOne;
}

/** Une este celular a un espacio que ya existe. */
export async function joinSpace(input, onProgress) {
  if (!syncAvailable) throw new Error('La nube aún no está configurada');
  const wanted = parseCode(input);
  if (wanted.length !== CODE_LEN || [...wanted].some((ch) => !ALPHABET.includes(ch))) {
    throw new Error('El código tiene 12 letras y números, por ejemplo ABCD-EFGH-JKLM');
  }
  if (wanted === code) return wanted;
  const { fs } = await loadFirebase();
  stopListening();
  code = wanted;
  let info;
  try {
    info = await withTimeout(
      fs.getDocFromServer(ref('info', 'espacio')),
      20000,
      'No se pudo conectar. Revisa tu internet e intenta otra vez.',
    );
  } catch (e) {
    code = null;
    throw new Error(friendlyError(e));
  }
  if (!info.exists()) {
    code = null;
    throw new Error('No encontré ese código. Revísalo e intenta otra vez.');
  }

  // Fechas: si el espacio ya tiene, se usan esas.
  const remoteDates = await fs.getDocFromServer(ref('info', 'fechas')).catch(() => null);
  if (remoteDates?.exists()) {
    const d = datesOf(remoteDates.data());
    if (d.anniversary) state.settings.anniversary = d.anniversary;
    if (d.birthday) state.settings.birthday = d.birthday;
    await storeSettings();
    await syncSpecialDates().catch(() => {});
  }
  // La nota de ejemplo vacía no se sube, para no repetirla.
  const untouched = (n) => n.title === TEMPLATE_NOTE.title && n.body === TEMPLATE_NOTE.body;
  state.notes = state.notes.filter((n) => !untouched(n));
  await storeNotes();

  await kvSet('sync', { code: wanted, since: Date.now() });
  rememberLocal();
  setStatus({ error: '', online: true });
  await uploadEverything(onProgress);
  return wanted;
}

/** Este celular deja de compartir. Lo que ya tiene se queda guardado aquí. */
export async function leaveSpace() {
  stopListening();
  code = null;
  lastNotes = lastPhotos = lastDates = null;
  pendingPhotos.clear();
  downloadQueue.clear();
  await kvSet('sync', null);
  setStatus({ online: false, pending: false, error: '' });
}

/** Enlace para invitar: abre la app con el código ya puesto. */
export function inviteLink(c = code) {
  const base =
    location.protocol === 'https:' && !location.hostname.endsWith('localhost')
      ? location.origin + location.pathname
      : 'https://jhonatanreynel864.github.io/luisaamor/';
  return `${base}#codigo=${formatCode(c)}`;
}

/** Si la app se abrió con un enlace de invitación, devuelve el código y lo quita de la dirección. */
export function takeInviteFromURL() {
  const m = location.hash.match(/codigo=([A-Za-z0-9-]+)/);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return parseCode(`codigo=${m[1]}`);
}
